import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { readConfig } from "@/lib/server/configFile";
import { pendantHub } from "@/lib/server/pendant";

/**
 * Step/dir/enable output (server side only).
 *
 * The outputs are owned by the C daemon `server/motiond` (RP1 PIO, built on the
 * Pi by install.sh). It receives timestamped position setpoints from the UI's
 * motion model, buffers them and replays them hardware-timed. Pin map:
 * docs/pinout.md.
 *
 * Enable policy (decided here, so it holds without a browser too):
 *  - A axis: enabled as soon as the daemon runs, disabled while the hardware
 *    E-stop is pressed, enabled again when it is released.
 *  - X axis: disabled until the operator presses "Home X". The ClearPath drive
 *    is configured to home on its first enable, so homing = enable, then wait
 *    for the drive's HLFB output (GPIO24, via the pendant helper). Observed
 *    sequence: EN off -> HLFB low; EN on -> HLFB high while the motor runs to
 *    the hard stop; homing done -> HLFB pulses LOW briefly, then high again.
 *    So: once EN is on and HLFB is high, the next HLFB drop (the helper's drop
 *    counter, so even a very short pulse is not missed) followed by HLFB high
 *    = homed. The daemon then gets `homed x` and X steps again. There is no time-out: a
 *    homing that never finishes (drive fault) is ended with the E-stop. X then
 *    stays enabled. The hardware E-stop disables it; it has to be homed again
 *    afterwards.
 *
 * Without the daemon (dev Mac, not built) `present` stays false and the UI
 * keeps running its mock.
 *
 * Motor test (Settings > Motor test): the UI arms the test and sends the wanted
 * step rate per axis (signed Hz) as a heartbeat. Steps only go out while the
 * pendant Enable button is HELD and the E-stop is released — decided here, not
 * in the browser, so a frozen or closed page cannot leave the motors running:
 * without a heartbeat for {@link TEST_HEARTBEAT_MS} the test disarms itself.
 */

export interface MotionState {
  /** Daemon running: the UI streams setpoints and real homing is used. */
  present: boolean;
  error: string | null;
  xEnabled: boolean;
  aEnabled: boolean;
  /** X enable/homing sequence in progress. */
  homing: boolean;
  estop: boolean;
  /** Soft stop latched in the daemon (until `resume`). */
  halted: boolean;
  /** Commanded positions in the UI's motor coordinates (mm, deg). */
  x: number;
  a: number;
  /** Setpoint buffer depth (ms) and how often it ran empty. */
  depthMs: number;
  starved: number;
  /** Motor test (see class doc). Rates are live, signed step rates (Hz). */
  test: MotorTestState;
}

export interface MotorTestState {
  armed: boolean;
  /** Enable held and E-stop released: the outputs are stepping. */
  running: boolean;
  xHz: number;
  aHz: number;
}

/** Wanted test rates from the UI: signed step frequency per axis (Hz). */
export interface MotorTestRequest {
  armed: boolean;
  xHz: number;
  aHz: number;
}

export type MotionEvent =
  | { event: "homed"; axis: "x" }
  | { event: "halted"; x: number; a: number };

type Listener = (msg: { state?: MotionState; event?: MotionEvent }) => void;

const BINARY = path.join(process.cwd(), "server", "motiond", "motiond");
const RETRY_MS = 3000;
const RETRY_MISSING_MS = 30000;

const ABSENT: MotionState = {
  present: false,
  error: null,
  xEnabled: false,
  aEnabled: false,
  homing: false,
  estop: false,
  halted: false,
  x: 0,
  a: 0,
  depthMs: 0,
  starved: 0,
  test: { armed: false, running: false, xHz: 0, aHz: 0 },
};

/** How often the HLFB is evaluated while X is homing. */
const HOMING_POLL_MS = 20;

/** Enable gap when a drive is reset after a motor error. */
const DRIVE_RESET_GAP_MS = 500;
/** Highest test step rate: minimum period = 2 x 2.5 µs pulse (motiond). */
export const TEST_MAX_HZ = 200_000;
/** The test disarms when the UI stops sending its heartbeat for this long. */
const TEST_HEARTBEAT_MS = 1500;

class MotionHub {
  private listeners = new Set<Listener>();
  private state: MotionState = { ...ABSENT };
  private proc: ChildProcessWithoutNullStreams | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private started = false;
  /** Hardware E-stop pressed (from the pendant helper). */
  private hwEstop = false;
  /** X HLFB level and drop counter from the pendant helper; null: helper not running. */
  private hlfbX: { high: boolean; drops: number } | null = null;
  /** X homing in progress, waiting for the drive's HLFB (see class doc). */
  private homeWatch: {
    /** The daemon has reported the homing sequence (status `homing`). */
    acked: boolean;
    /**
     * HLFB drop count once EN was on and HLFB high (motor running to the hard
     * stop); null = not there yet. The next drop marks the end of homing.
     */
    runDrops: number | null;
    /** The end-of-homing LOW pulse has been seen. */
    pulseSeen: boolean;
  } | null = null;
  private homeTimer: NodeJS.Timeout | null = null;
  /** Pendant Enable button held (hold-to-run for the motor test). */
  private enableHeld = false;
  private test: MotorTestRequest = { armed: false, xHz: 0, aHz: 0 };
  private testTimer: NodeJS.Timeout | null = null;
  /** Last `tv` line sent, to avoid repeating it. */
  private testSent = "";
  private stopping = false;
  private limitOverride: Partial<Record<"x" | "a", { speed: number; accel: number }>> = {};

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn({ state: this.state });
    this.start();
    return () => {
      this.listeners.delete(fn);
    };
  }

  start() {
    if (this.started) return;
    this.started = true;
    pendantHub.subscribe((p) => {
      this.hlfbX = p.present ? { high: p.hlfbX, drops: p.hlfbXDrops } : null;
      if (this.homeWatch) this.checkHoming();
      const enable = p.present && p.enable;
      if (enable !== this.enableHeld) {
        this.enableHeld = enable;
        this.applyTest();
      }
      const pressed = p.present && !p.estopOk;
      if (pressed === this.hwEstop) return;
      this.hwEstop = pressed;
      this.applyEstop();
      this.applyTest();
    });
    void this.spawnDaemon();
  }

  /** Forward UI setpoints: [t (s), x (mm), a (deg)]. */
  setpoints(points: [number, number, number][]) {
    if (!this.proc?.stdin.writable || points.length === 0) return;
    let out = "";
    for (const [t, x, a] of points) {
      out += `sp ${t.toFixed(5)} ${x.toFixed(6)} ${a.toFixed(6)}\n`;
    }
    this.proc.stdin.write(out);
  }

  homeX(): boolean {
    if (!this.state.present || this.hwEstop) return false;
    this.send("home x");
    console.log("[motion] X homing — waiting for the drive's HLFB");
    this.homeWatch = { acked: false, runDrops: null, pulseSeen: false };
    if (!this.homeTimer) {
      this.homeTimer = setInterval(() => this.checkHoming(), HOMING_POLL_MS);
    }
    return true;
  }

  /** Finish X homing from the HLFB (see class doc). */
  private checkHoming() {
    const w = this.homeWatch;
    const s = this.state;
    if (!w || !s.present) return this.endHomeWatch();
    if (!s.homing) {
      // Not acknowledged yet, or the daemon ended the sequence itself
      // (E-stop, X disabled by a drive reset).
      if (w.acked) this.endHomeWatch();
      return;
    }
    w.acked = true;
    const h = this.hlfbX;
    // EN gap before the re-enable, or no HLFB reading at all.
    if (!s.xEnabled || h == null) return;
    if (w.runDrops == null) {
      // EN on: wait for HLFB high (motor running to the hard stop).
      if (!h.high) return;
      w.runDrops = h.drops;
      console.log("[motion] X drive homing (EN on, HLFB high) — waiting for the LOW pulse");
      return;
    }
    if (!w.pulseSeen) {
      if (h.drops === w.runDrops && h.high) return;
      w.pulseSeen = true;
      console.log("[motion] X HLFB LOW pulse (homing complete)");
    }
    if (h.high) {
      console.log("[motion] X drive reports homing done (HLFB high again)");
      this.send("homed x");
      this.endHomeWatch();
    }
  }

  private endHomeWatch() {
    this.homeWatch = null;
    if (this.homeTimer) clearInterval(this.homeTimer);
    this.homeTimer = null;
  }

  halt() {
    this.send("halt");
  }

  /**
   * Clear a latched ClearPath fault (motor error): the drive only leaves its
   * shutdown state after a disable. X stays disabled — it is re-enabled by
   * "Home X", which also homes it. A is enabled again after a short gap.
   */
  resetDrive(axis: "x" | "a") {
    console.log(`[motion] resetting ${axis.toUpperCase()} drive after a motor error`);
    this.send(`enable ${axis} 0`);
    if (axis === "a") {
      setTimeout(() => {
        if (!this.hwEstop) this.send("enable a 1");
      }, DRIVE_RESET_GAP_MS);
    }
  }

  /**
   * Motor test heartbeat from the UI (arm / disarm + wanted rates). Must be
   * repeated at least every {@link TEST_HEARTBEAT_MS} while armed.
   */
  motorTest(req: MotorTestRequest) {
    const clampHz = (v: number) =>
      Math.max(-TEST_MAX_HZ, Math.min(TEST_MAX_HZ, Number.isFinite(v) ? v : 0));
    const wasArmed = this.test.armed;
    this.test = { armed: req.armed, xHz: clampHz(req.xHz), aHz: clampHz(req.aHz) };
    if (this.testTimer) clearTimeout(this.testTimer);
    this.testTimer = null;
    if (req.armed) {
      this.testTimer = setTimeout(() => {
        console.warn("[motion] motor test heartbeat lost — disarmed");
        this.motorTest({ armed: false, xHz: 0, aHz: 0 });
      }, TEST_HEARTBEAT_MS);
    }
    if (req.armed !== wasArmed) {
      console.log(`[motion] motor test ${req.armed ? "armed" : "disarmed"}`);
      this.testSent = "";
      this.send(`test ${req.armed ? 1 : 0}`);
    }
    this.applyTest();
  }

  /** Rates that may go out right now: only while armed, Enable held, no E-stop. */
  private applyTest() {
    const t = this.test;
    const running = t.armed && this.enableHeld && !this.hwEstop;
    const x = running ? t.xHz : 0;
    const a = running ? t.aHz : 0;
    if (t.armed) {
      const line = `tv ${x.toFixed(1)} ${a.toFixed(1)}`;
      if (line !== this.testSent) {
        this.testSent = line;
        this.send(line);
      }
    }
    // Without the daemon (dev) the rates are mirrored directly so the UI works.
    const live = this.state.present
      ? { xHz: this.state.test.xHz, aHz: this.state.test.aHz }
      : { xHz: x, aHz: a };
    const next: MotorTestState = { armed: t.armed, running, ...live };
    const cur = this.state.test;
    if (
      cur.armed !== next.armed ||
      cur.running !== next.running ||
      cur.xHz !== next.xHz ||
      cur.aHz !== next.aHz
    ) {
      this.set({ test: next });
    }
  }

  resume() {
    this.send("resume");
  }

  /**
   * Acceleration test (Settings): temporarily raise one axis' safety limits in
   * the daemon to the test values (never below config.yaml), otherwise its
   * limiter would clip — and overshoot — the faster test moves. `null` ends
   * the override. 10 % headroom covers the UI's per-frame discretization.
   */
  async setLimitOverride(axis: "x" | "a", lim: { speed: number; accel: number } | null) {
    this.limitOverride = { ...this.limitOverride, [axis]: lim ?? undefined };
    await this.reconfigure();
  }

  /** Push changed steps / limits from config.yaml into the running daemon. */
  async reconfigure() {
    try {
      const cfg = await readConfig();
      const lim = (axis: "x" | "a") => {
        const o = this.limitOverride[axis];
        const c = cfg.axes[axis];
        return o
          ? `${Math.max(c.maxSpeed, o.speed * 1.1)} ${Math.max(c.maxAccel, o.accel * 1.1)}`
          : `${c.maxSpeed} ${c.maxAccel}`;
      };
      this.send(`cfg ${cfg.xAxisSteps} ${cfg.aAxisSteps / 360} ${lim("x")} ${lim("a")}`);
    } catch (err) {
      console.error(`[motion] reconfigure failed: ${(err as Error).message}`);
    }
  }

  /**
   * Restart the daemon so changed start-up options (direction inversion,
   * enable polarity, buffer) take effect. Stops it cleanly with `quit` (never
   * a plain kill — see {@link shutdown}); X loses its home.
   */
  async restart(): Promise<void> {
    if (this.stopping) return;
    const proc = this.proc;
    if (!proc) return; // not running: the next (re)spawn reads the new config
    this.proc = null; // the exit handler ignores this process now
    console.log("[motion] restarting motiond (config changed)");
    await new Promise<void>((resolve) => {
      const done = setTimeout(() => {
        console.error("[motion] motiond did not quit in time — killing it");
        proc.kill("SIGKILL");
        resolve();
      }, 4000);
      proc.once("exit", () => {
        clearTimeout(done);
        resolve();
      });
      if (proc.stdin.writable) proc.stdin.write("quit\n");
    });
    this.set({ ...ABSENT });
    await this.spawnDaemon();
  }

  /**
   * Server shutdown: let motiond stop cleanly (`quit`: finish the queued
   * words, disable the drivers, release the PIO) and do not respawn it.
   * Killing it hard in the middle of a DMA transfer leaves the RP1 PIO DMA
   * channel stuck until the next reboot (no steps, homing never finishes).
   */
  async shutdown(): Promise<void> {
    this.stopping = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.testTimer) clearTimeout(this.testTimer);
    this.endHomeWatch();
    const proc = this.proc;
    if (!proc) return;
    await new Promise<void>((resolve) => {
      const done = setTimeout(() => {
        console.error("[motion] motiond did not quit in time — killing it");
        proc.kill("SIGKILL");
        resolve();
      }, 4000);
      proc.once("exit", () => {
        clearTimeout(done);
        resolve();
      });
      this.send("quit");
    });
  }

  private send(line: string) {
    if (this.proc?.stdin.writable) this.proc.stdin.write(`${line}\n`);
  }

  private applyEstop() {
    if (!this.state.present) return;
    if (this.hwEstop) {
      this.send("estop 1");
    } else {
      this.send("estop 0");
      this.send("enable a 1"); // A comes back on its own; X needs homing
    }
  }

  private emit(msg: { state?: MotionState; event?: MotionEvent }) {
    for (const fn of this.listeners) fn(msg);
  }

  private set(patch: Partial<MotionState>) {
    this.state = { ...this.state, ...patch };
    this.emit({ state: this.state });
  }

  private async spawnDaemon() {
    if (this.proc || this.retryTimer || this.stopping) return;
    try {
      await access(BINARY);
    } catch {
      this.failed("motiond not built (server/motiond)");
      return;
    }
    let args: string[];
    try {
      const cfg = await readConfig();
      const mo = cfg.output;
      args = [
        `--x-spm=${cfg.xAxisSteps}`,
        `--a-spd=${cfg.aAxisSteps / 360}`,
        `--x-vmax=${cfg.axes.x.maxSpeed}`,
        `--x-amax=${cfg.axes.x.maxAccel}`,
        `--a-vmax=${cfg.axes.a.maxSpeed}`,
        `--a-amax=${cfg.axes.a.maxAccel}`,
        `--buffer-ms=${mo.bufferMs}`,
      ];
      if (mo.xInvertDir) args.push("--x-invert-dir");
      if (mo.aInvertDir) args.push("--a-invert-dir");
      if (mo.enableActiveLow) args.push("--enable-active-low");
    } catch (err) {
      this.failed(`config: ${(err as Error).message}`);
      return;
    }

    const proc = spawn(BINARY, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;
    let lastError: string | null = null;

    createInterface({ input: proc.stdout }).on("line", (line) => {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      switch (m.type) {
        case "ready":
          console.log("[motion] daemon ready");
          this.endHomeWatch();
          this.set({ ...ABSENT, present: true });
          if (this.hwEstop) this.send("estop 1");
          else this.send("enable a 1");
          if (this.limitOverride.x || this.limitOverride.a) void this.reconfigure();
          if (this.test.armed) {
            this.testSent = "";
            this.send("test 1");
            this.applyTest();
          }
          break;
        case "status": {
          const next: MotionState = {
            present: true,
            error: null,
            xEnabled: m.xEn === 1,
            aEnabled: m.aEn === 1,
            homing: m.homing === 1,
            estop: m.estop === 1,
            halted: m.halted === 1,
            x: Number(m.x),
            a: Number(m.a),
            depthMs: Number(m.depthMs),
            starved: Number(m.starved),
            test: {
              armed: this.test.armed,
              running: this.test.armed && this.enableHeld && !this.hwEstop,
              xHz: Number(m.xHz) || 0,
              aHz: Number(m.aHz) || 0,
            },
          };
          this.state = next;
          this.emit({ state: next });
          break;
        }
        case "homed":
          console.log("[motion] X homed");
          this.emit({ event: { event: "homed", axis: "x" } });
          break;
        case "halted":
          this.emit({ event: { event: "halted", x: Number(m.x), a: Number(m.a) } });
          break;
        case "error":
          lastError = String(m.message);
          break;
      }
    });
    createInterface({ input: proc.stderr }).on("line", (line) => {
      lastError = line;
      console.error(`[motion] ${line}`);
    });
    proc.stdin.on("error", () => {
      /* daemon died; handled by "exit" */
    });
    proc.on("error", (err) => {
      lastError = err.message;
    });
    proc.on("exit", () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.failed(lastError ?? "motiond exited");
    });
  }

  private failed(error: string) {
    if (this.stopping) return;
    if (this.state.present || this.state.error !== error) {
      if (this.state.present) console.error(`[motion] lost: ${error}`);
      this.set({ ...ABSENT, error });
      this.applyTest();
    }
    const delay = /not built|not available/.test(error) ? RETRY_MISSING_MS : RETRY_MS;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.spawnDaemon();
    }, delay);
  }
}

// Survive Next.js dev hot reloads: one hub per process.
const g = globalThis as unknown as { __camGrinderMotion?: MotionHub };
export const motionHub: MotionHub = (g.__camGrinderMotion ??= new MotionHub());

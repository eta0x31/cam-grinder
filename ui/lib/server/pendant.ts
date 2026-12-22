import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import type { PendantSettings } from "@/lib/types";
import { readConfig } from "@/lib/server/configFile";
import { createInterface } from "node:readline";

/**
 * MPG pendant switches + E-stop + worklight (server side only).
 *
 * The GPIO lines are owned by a small Python helper (`server/pendant_gpio.py`,
 * libgpiod v2) that reports switch changes as JSON lines and drives the
 * worklight from stdin commands. The encoder itself is handled separately by
 * the kernel (see mpg.ts). Pin map: docs/pinout.md.
 *
 * Worklight rules (decided here, so they work without a browser too): the
 * light signals "the machine can be moved".
 *  - off while an E-stop is active: the pendant E-stop (read here) or the
 *    on-screen / motor-error E-stop the UI reports via {@link PendantHub.setLocked},
 *  - otherwise on while the handwheel is active (axis selector on X or Y/A),
 *  - blinks while the handwheel keeps hitting a soft limit (the UI reports
 *    each blocked detent via {@link PendantHub.limitHit}); back to steady once
 *    no limit hit arrived for {@link LIMIT_HOLD_MS},
 *  - off otherwise.
 *
 * Without the hardware (dev Mac) the helper exits immediately; in development
 * the state can then be simulated via {@link PendantHub.simulate}.
 */

export type PendantAxis = "X" | "A" | null;
export type PendantMultiplier = 1 | 10 | 100;

export interface PendantState {
  /** Hardware switches are being read (helper running) or simulated. */
  present: boolean;
  /** The state comes from the dev simulation, not real GPIO. */
  simulated: boolean;
  /** Selected axis; null = selector off (Z / 4 / between positions). */
  axis: PendantAxis;
  multiplier: PendantMultiplier;
  /** Enable button held (momentary): play / pause of the auto feed, finish. */
  enable: boolean;
  /** E-stop circuit closed (GPIO4 high). false = E-stop pressed / cable broken. */
  estopOk: boolean;
  /** ClearPath HLFB lines (GPIO24 / 25): true = motor healthy (high). */
  hlfbX: boolean;
  hlfbA: boolean;
  /**
   * Falling HLFB edges counted by the helper. A short fault may already be over
   * when the state is read; the counter still shows that it happened.
   */
  hlfbXDrops: number;
  hlfbADrops: number;
  /** Current worklight command. */
  light: LightMode;
  /** Why the hardware is unavailable, if it is. */
  error: string | null;
}

export type LightMode = "off" | "on" | "blink";

type Listener = (s: PendantState) => void;

const HELPER = path.join(process.cwd(), "server", "pendant_gpio.py");
const RETRY_MS = 3000;
const RETRY_MISSING_MS = 30000;
/**
 * Pendant timing comes from the machine config (Settings > Machine, "Pendant &
 * worklight"): blink at soft limits (default on), blink hold after the last
 * blocked detent, and — passed to
 * the GPIO helper as environment — blink period and axis-selector debounce.
 */

const ABSENT: PendantState = {
  present: false,
  simulated: false,
  axis: null,
  multiplier: 1,
  enable: false,
  estopOk: true,
  hlfbX: true,
  hlfbA: true,
  hlfbXDrops: 0,
  hlfbADrops: 0,
  light: "off",
  error: null,
};

class PendantHub {
  private listeners = new Set<Listener>();
  private state: PendantState = { ...ABSENT };
  private proc: ChildProcessWithoutNullStreams | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private limitTimer: NodeJS.Timeout | null = null;
  private limitActive = false;
  private started = false;
  private settings: PendantSettings | null = null;
  /** The UI reports a latched soft / motor-error E-stop. */
  private locked = false;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    if (!this.started) {
      this.started = true;
      this.spawnHelper();
    }
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** The UI blocked a handwheel detent at a soft limit: blink the light. */
  limitHit() {
    this.limitActive = true;
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = setTimeout(() => {
      this.limitTimer = null;
      this.limitActive = false;
      this.updateLight();
    }, this.settings?.limitBlinkHoldMs ?? 1500);
    this.updateLight();
  }

  /**
   * The UI latched (true) or cleared (false) an on-screen or motor-error
   * E-stop: the machine cannot be moved, so the worklight goes off.
   */
  setLocked(locked: boolean) {
    if (locked === this.locked) return;
    this.locked = locked;
    this.updateLight();
  }

  /** Dev only: fake switch positions while no hardware is present. */
  simulate(
    patch: Partial<
      Pick<PendantState, "axis" | "multiplier" | "estopOk" | "enable" | "hlfbX" | "hlfbA">
    >,
  ) {
    if (process.env.NODE_ENV === "production") return false;
    if (this.state.present && !this.state.simulated) return false;
    const s = this.state;
    const drops = {
      hlfbXDrops: s.hlfbXDrops + (patch.hlfbX === false && s.hlfbX ? 1 : 0),
      hlfbADrops: s.hlfbADrops + (patch.hlfbA === false && s.hlfbA ? 1 : 0),
    };
    this.set({ ...patch, ...drops, present: true, simulated: true });
    this.updateLight();
    return true;
  }

  /** Per axis: drop count and time of the last HLFB log line. */
  private hlfbLog = { X: { drops: 0, at: 0 }, A: { drops: 0, at: 0 } };

  /**
   * Log HLFB level changes and drops — at most once per second per axis, a
   * chattering line would otherwise flood the journal.
   */
  private logHlfb(msg: Record<string, unknown>, firstState: boolean) {
    const now = Date.now();
    for (const ax of ["X", "A"] as const) {
      const ok = msg[`hlfb${ax}`] !== false;
      const drops = Number(msg[`hlfb${ax}Drops`]) || 0;
      const log = this.hlfbLog[ax];
      if (firstState) {
        log.drops = drops;
        log.at = now;
        console.log(`[pendant] HLFB ${ax} ${ok ? "high (healthy)" : "LOW (fault)"}`);
        continue;
      }
      const changed = drops !== log.drops || ok !== this.state[`hlfb${ax}`];
      if (!changed || now - log.at < 1000) continue;
      const n = Math.max(0, drops - log.drops);
      console.log(
        `[pendant] HLFB ${ax} ${ok ? "high (healthy)" : "LOW (fault)"}` +
          (n ? `, ${n} drop${n === 1 ? "" : "s"} in ${((now - log.at) / 1000).toFixed(1)} s` : ""),
      );
      log.drops = drops;
      log.at = now;
    }
  }

  private set(patch: Partial<PendantState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private updateLight() {
    const s = this.state;
    const active = s.present && s.axis != null && s.estopOk && !this.locked;
    const light: LightMode = !active
      ? "off"
      : this.settings?.blinkOnLimit && this.limitActive
        ? "blink"
        : "on";
    if (light === s.light) return;
    this.set({ light });
    this.sendLight();
  }

  private sendLight() {
    if (this.proc?.stdin.writable) this.proc.stdin.write(`light ${this.state.light}\n`);
  }

  /** Re-read the pendant settings; restart the helper if its timing changed. */
  async reconfigure(): Promise<void> {
    const prev = this.settings;
    try {
      this.settings = (await readConfig()).pendant;
    } catch {
      return;
    }
    this.updateLight();
    const s = this.settings;
    if (
      prev &&
      this.proc &&
      (prev.axisDebounceMs !== s.axisDebounceMs ||
        prev.blinkHalfPeriodMs !== s.blinkHalfPeriodMs)
    ) {
      console.log("[pendant] restarting helper (timing changed)");
      this.proc.stdin.end(); // EOF: helper exits; the exit handler respawns it
    }
  }

  private async spawnHelper() {
    if (this.proc || this.retryTimer) return;
    if (!this.settings) {
      try {
        this.settings = (await readConfig()).pendant;
      } catch {
        /* defaults */
      }
      if (this.proc || this.retryTimer) return;
    }
    const s = this.settings;
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn("python3", ["-u", HELPER], {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          ...(s && {
            CAM_GRINDER_AXIS_DEBOUNCE_S: String(s.axisDebounceMs / 1000),
            CAM_GRINDER_BLINK_HALF_PERIOD_S: String(s.blinkHalfPeriodMs / 1000),
          }),
        },
      });
    } catch (err) {
      this.helperFailed((err as Error).message);
      return;
    }
    this.proc = proc;
    let lastError: string | null = null;

    createInterface({ input: proc.stdout }).on("line", (line) => {
      let msg: { type?: string; [k: string]: unknown };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.type === "error") {
        lastError = String(msg.message);
      } else if (msg.type === "state") {
        const firstState = !this.state.present || this.state.simulated;
        const estopOk = msg.estopOk !== false;
        if (firstState || estopOk !== this.state.estopOk) {
          console.log(`[pendant] E-stop ${estopOk ? "released (OK)" : "PRESSED"}`);
        }
        this.logHlfb(msg, firstState);
        this.set({
          present: true,
          simulated: false,
          axis: msg.axis === "X" || msg.axis === "A" ? msg.axis : null,
          multiplier: msg.mult === 10 || msg.mult === 100 ? msg.mult : 1,
          enable: msg.enable === true,
          estopOk,
          hlfbX: msg.hlfbX !== false,
          hlfbA: msg.hlfbA !== false,
          hlfbXDrops: Number(msg.hlfbXDrops) || 0,
          hlfbADrops: Number(msg.hlfbADrops) || 0,
          error: null,
        });
        // A fresh helper starts with the light off: resend the command.
        if (firstState) this.sendLight();
        this.updateLight();
      }
    });
    createInterface({ input: proc.stderr }).on("line", (line) => {
      lastError = line;
      console.error(`[pendant] ${line}`);
    });
    proc.stdin.on("error", () => {
      /* helper died; handled by "exit" */
    });
    proc.on("error", (err) => {
      lastError = err.message;
    });
    proc.on("exit", () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.helperFailed(lastError ?? "pendant helper exited");
    });
  }

  /** Server shutdown: stop the helper (light off) and do not respawn it. */
  async shutdown(): Promise<void> {
    this.stopping = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const proc = this.proc;
    if (!proc) return;
    await new Promise<void>((resolve) => {
      const done = setTimeout(() => {
        proc.kill("SIGKILL");
        resolve();
      }, 2000);
      proc.once("exit", () => {
        clearTimeout(done);
        resolve();
      });
      proc.stdin.end(); // EOF: the helper switches the light off and exits
    });
  }

  private helperFailed(error: string) {
    if (this.stopping) return;
    if (!this.state.simulated) {
      const changed = this.state.present || this.state.error !== error;
      if (changed) {
        if (this.state.present) console.error(`[pendant] lost: ${error}`);
        this.set({ ...ABSENT, error });
      }
    }
    // No GPIO library at all (dev Mac): no point in retrying often.
    const delay = /not available/.test(error) ? RETRY_MISSING_MS : RETRY_MS;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.spawnHelper();
    }, delay);
  }
}

// Survive Next.js dev hot reloads: one hub per process.
const g = globalThis as unknown as { __camGrinderPendant?: PendantHub };
export const pendantHub: PendantHub = (g.__camGrinderPendant ??= new PendantHub());

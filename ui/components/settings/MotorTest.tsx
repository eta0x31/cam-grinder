"use client";

import { useEffect, useRef, useState } from "react";
import { SevenSegment } from "@/components/machine/SevenSegment";
import { Numpad } from "@/components/ui/Numpad";
import { SwipeToUnlock } from "@/components/ui/SwipeToUnlock";
import type { MachineConfig } from "@/lib/types";
import {
  type MotorTestInfo,
  type PendantMultiplier,
  postMotion,
  useMotion,
  useMpgCapture,
  usePendant,
} from "@/lib/useMpg";

/**
 * Speed test (Settings > Speed test): run each motor at a constant step rate,
 * e.g. to find the highest frequency the driver board passes cleanly.
 *
 * Safety: the test has to be unlocked (warning + swipe) and steps only go out
 * while the pendant Enable button is HELD — the server enforces that (and
 * disarms when this page stops sending its heartbeat), see
 * lib/server/motion.ts. The motor shafts must be decoupled from the machine,
 * so afterwards X has to be homed and A zeroed again.
 */

type AxisId = "x" | "a";
type Unit = "hz" | "speed";

interface AxisSetting {
  unit: Unit;
  /** Value in the selected unit (Hz, or mm/s for X / rpm for A). Always ≥ 0. */
  value: number;
  dir: 1 | -1;
}

/** Highest test rate: minimum period = 2 × 2.5 µs pulse (motiond). */
const MAX_HZ = 200_000;
const HEARTBEAT_MS = 400;

/** Handwheel step per detent for ×1 / ×10 / ×100. */
const WHEEL_STEP: Record<AxisId, Record<Unit, Record<PendantMultiplier, number>>> = {
  x: { hz: { 1: 100, 10: 1000, 100: 10000 }, speed: { 1: 0.1, 10: 1, 100: 10 } },
  a: { hz: { 1: 100, 10: 1000, 100: 10000 }, speed: { 1: 1, 10: 10, 100: 100 } },
};

const AXIS_INFO: Record<AxisId, { label: string; sub: string; speedUnit: string }> = {
  x: { label: "X", sub: "wheel feed", speedUnit: "mm/s" },
  a: { label: "A", sub: "cam rotation", speedUnit: "rpm" },
};

// Kept for the session, so reopening the tab keeps the last values.
let remembered: Record<AxisId, AxisSetting> = {
  x: { unit: "hz", value: 1000, dir: 1 },
  a: { unit: "hz", value: 1000, dir: 1 },
};

interface MotorTestProps {
  config: MachineConfig | null;
  /** Called when the test is unlocked: the machine references are gone. */
  onArmed: () => void;
}

export function MotorTest({ config, onArmed }: MotorTestProps) {
  const pendant = usePendant();
  const motion = useMotion();
  const [axes, setAxes] = useState(remembered);
  const [armed, setArmed] = useState(false);
  const [edit, setEdit] = useState<AxisId | null>(null);

  useEffect(() => {
    remembered = axes;
  }, [axes]);

  // Steps per unit of the "speed" display: X steps/mm, A steps per rpm (= Hz).
  const perSpeed: Record<AxisId, number> = {
    x: config?.xAxisSteps ?? 800,
    a: (config?.aAxisSteps ?? 1200) / 60,
  };
  const toHz = (id: AxisId, s: AxisSetting) =>
    s.unit === "hz" ? s.value : s.value * perSpeed[id];
  const maxIn = (id: AxisId, unit: Unit) =>
    unit === "hz" ? MAX_HZ : MAX_HZ / perSpeed[id];
  const signedHz = (id: AxisId) => Math.min(MAX_HZ, toHz(id, axes[id])) * axes[id].dir;

  const update = (id: AxisId, patch: Partial<AxisSetting>) =>
    setAxes((prev) => {
      const next = { ...prev[id], ...patch };
      next.value = Math.max(0, Math.min(maxIn(id, next.unit), next.value));
      return { ...prev, [id]: next };
    });

  const setUnit = (id: AxisId, unit: Unit) => {
    const s = axes[id];
    if (s.unit === unit) return;
    const hz = toHz(id, s);
    const raw = unit === "hz" ? hz : hz / perSpeed[id];
    update(id, { unit, value: roundFor(id, unit, raw) });
  };

  // Handwheel: the pendant axis selector picks the axis, the multiplier the
  // step. Taken exclusively while this page is open (no machine jogging).
  const selected: AxisId | null =
    pendant.axis === "X" ? "x" : pendant.axis === "A" ? "a" : null;
  useMpgCapture(true, (detents) => {
    if (!selected) return;
    const s = axes[selected];
    const step = WHEEL_STEP[selected][s.unit][pendant.multiplier];
    update(selected, { value: roundFor(selected, s.unit, s.value + detents * step) });
  });

  // Heartbeat to the server while armed (and one final "disarmed").
  const xHz = signedHz("x");
  const aHz = signedHz("a");
  const rates = useRef({ xHz, aHz });
  useEffect(() => {
    rates.current = { xHz, aHz };
  }, [xHz, aHz]);
  useEffect(() => {
    if (!armed) return;
    const beat = () => void postMotion({ test: { armed: true, ...rates.current } });
    beat();
    const id = setInterval(beat, HEARTBEAT_MS);
    return () => {
      clearInterval(id);
      void postMotion({ test: { armed: false, xHz: 0, aHz: 0 } });
    };
  }, [armed]);
  // Rate changes go out right away (not only with the next heartbeat).
  useEffect(() => {
    if (armed) void postMotion({ test: { armed: true, xHz, aHz } });
  }, [armed, xHz, aHz]);

  const t = motion.test;
  const estop = !pendant.estopOk;
  const live: Record<AxisId, number> = { x: t.xHz, a: t.aHz };
  const driverOn: Record<AxisId, boolean> = { x: motion.xEnabled, a: motion.aEnabled };

  // The E-stop locks the test again (unlocking needs a new swipe). Leaving the
  // tab locks it too: the component unmounts and the heartbeat stops.
  if (armed && estop) setArmed(false);

  if (!armed) {
    return (
      <UnlockPanel
        estop={estop}
        onUnlock={() => {
          setArmed(true);
          onArmed();
        }}
      />
    );
  }

  return (
    <div className="flex h-full flex-col gap-3">
      <StatusBar
        test={t}
        enableHeld={pendant.enable}
        pendantPresent={pendant.present}
        daemon={motion.present}
      />

      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
        {(["x", "a"] as const).map((id) => (
          <AxisCard
            key={id}
            id={id}
            setting={axes[id]}
            perSpeed={perSpeed[id]}
            selected={selected === id}
            multiplier={pendant.multiplier}
            liveHz={live[id]}
            outputting={armed && t.running}
            driverOn={driverOn[id]}
            daemon={motion.present}
            onUnit={(u) => setUnit(id, u)}
            onDir={(d) => update(id, { dir: d })}
            onEdit={() => setEdit(id)}
          />
        ))}
      </div>

      {edit && (
        <Numpad
          title={`${AXIS_INFO[edit].label} axis — test ${axes[edit].unit === "hz" ? "frequency" : "speed"}`}
          unit={axes[edit].unit === "hz" ? "Hz" : AXIS_INFO[edit].speedUnit}
          initialValue={axes[edit].value}
          allowDecimal={axes[edit].unit === "speed"}
          onCancel={() => setEdit(null)}
          onConfirm={(v) => {
            const id = edit;
            setEdit(null);
            update(id, { value: roundFor(id, axes[id].unit, v) });
          }}
        />
      )}
    </div>
  );
}

function roundFor(id: AxisId, unit: Unit, v: number): number {
  if (unit === "hz" || id === "a") return Math.max(0, Math.round(v));
  return Math.max(0, Math.round(v * 10) / 10);
}

function fmtHz(hz: number): string {
  const a = Math.abs(hz);
  if (a >= 1000) return `${(a / 1000).toFixed(a >= 100_000 ? 0 : 1)} kHz`;
  return `${a.toFixed(0)} Hz`;
}

// --- Status bar --------------------------------------------------------------

function StatusBar({
  test,
  enableHeld,
  pendantPresent,
  daemon,
}: {
  test: MotorTestInfo;
  enableHeld: boolean;
  pendantPresent: boolean;
  daemon: boolean;
}) {
  const running = test.running;
  const text = running
    ? "▶ RUNNING — release Enable to stop"
    : pendantPresent
      ? "Hold ENABLE on the pendant to run"
      : "Pendant not connected — the test cannot run";
  return (
    <div
      className={`flex shrink-0 items-center gap-3 rounded-xl border px-4 py-1.5 ${
        running ? "motor-test-pulse border-ok bg-ok/15 text-ok" : "border-border bg-surface text-muted"
      }`}
    >
      <span className="text-base font-semibold">{text}</span>
      {!daemon && <span className="text-xs text-muted">step daemon off — simulated</span>}
      <span className="ml-auto" />
      <Chip on={pendantPresent && enableHeld} label="ENABLE" />
    </div>
  );
}

function Chip({ on, label }: { on: boolean; label: string }) {
  return (
    <span
      className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-sm font-bold ${
        on ? "border-ok bg-ok text-bg" : "border-border text-muted"
      }`}
    >
      <span className={`h-2.5 w-2.5 rounded-full ${on ? "bg-bg" : "bg-border"}`} />
      {label}
    </span>
  );
}

// --- Axis card ---------------------------------------------------------------

function AxisCard({
  id,
  setting,
  perSpeed,
  selected,
  multiplier,
  liveHz,
  outputting,
  driverOn,
  daemon,
  onUnit,
  onDir,
  onEdit,
}: {
  id: AxisId;
  setting: AxisSetting;
  perSpeed: number;
  selected: boolean;
  multiplier: PendantMultiplier;
  liveHz: number;
  outputting: boolean;
  driverOn: boolean;
  daemon: boolean;
  onUnit: (u: Unit) => void;
  onDir: (d: 1 | -1) => void;
  onEdit: () => void;
}) {
  const info = AXIS_INFO[id];
  const hz = Math.min(MAX_HZ, setting.unit === "hz" ? setting.value : setting.value * perSpeed);
  const display =
    setting.unit === "hz"
      ? setting.value.toFixed(0)
      : id === "x"
        ? setting.value.toFixed(1)
        : setting.value.toFixed(0);
  const other =
    setting.unit === "hz"
      ? `= ${fmtSpeed(id, hz / perSpeed)} ${info.speedUnit}`
      : `= ${fmtHz(hz)}`;
  const step = WHEEL_STEP[id][setting.unit][multiplier];
  const stepLabel = setting.unit === "hz" ? fmtHz(step) : `${step} ${info.speedUnit}`;
  const liveSpeed = Math.abs(liveHz) / perSpeed;

  return (
    <section
      className={`relative flex min-h-0 flex-col gap-3 rounded-2xl border bg-surface p-4 ${
        selected ? "border-accent ring-2 ring-accent" : "border-border"
      }`}
    >
      {selected && (
        <span className="absolute -top-2.5 left-4 rounded-md bg-accent px-1.5 py-0.5 text-[0.55rem] leading-none font-bold tracking-wider text-bg">
          MPG · {stepLabel} / detent
        </span>
      )}

      {/* Header: axis + driver state */}
      <div className="flex items-center gap-3">
        <span className="text-3xl font-bold">{info.label}</span>
        <span className="text-sm text-muted">{info.sub}</span>
        <span
          className={`ml-auto rounded-md border px-2 py-0.5 text-xs font-semibold ${
            driverOn ? "border-ok text-ok" : "border-border text-muted"
          }`}
          title={
            driverOn
              ? "Driver enable output is on"
              : "Driver enable is off: pulses still go out (scope), but the drive ignores them"
          }
        >
          {daemon ? (driverOn ? "DRIVER ON" : "DRIVER OFF") : "NO OUTPUT"}
        </span>
      </div>

      {/* Set value */}
      <div className="flex items-stretch gap-3">
        <button
          type="button"
          onClick={onEdit}
          className="flex flex-1 flex-col items-center justify-center gap-1 rounded-xl bg-bg px-3 py-2 active:bg-surface-2"
        >
          <span className="flex items-center gap-3">
            <SevenSegment value={display} className="h-12" />
            <span className="font-mono text-base text-muted">
              {setting.unit === "hz" ? "Hz" : info.speedUnit}
            </span>
          </span>
          <span className="whitespace-nowrap font-mono text-xs text-muted">
            {other} · {hz > 0 ? fmtPeriod(1e6 / hz) : "—"}
          </span>
        </button>
        <div className="flex flex-col gap-2">
          <Segmented
            options={[
              { id: "hz", label: "Hz" },
              { id: "speed", label: info.speedUnit },
            ]}
            value={setting.unit}
            onChange={(u) => onUnit(u as Unit)}
          />
          <Segmented
            options={[
              { id: "-1", label: id === "a" ? "↺ −" : "◀ −" },
              { id: "1", label: id === "a" ? "+ ↻" : "+ ▶" },
            ]}
            value={String(setting.dir)}
            onChange={(d) => onDir(d === "1" ? 1 : -1)}
          />
        </div>
      </div>

      {/* Live output */}
      <div className="flex min-h-0 flex-1 items-center gap-4 rounded-xl bg-bg p-3">
        <Rotor
          hz={liveHz}
          stepsPerRev={id === "x" ? perSpeed : perSpeed * 60}
          active={outputting && liveHz !== 0}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted">
              Output now
            </span>
            <span
              className={`font-mono text-2xl tabular-nums ${liveHz !== 0 ? "text-ok" : "text-muted"}`}
            >
              {liveHz < 0 ? "−" : ""}
              {fmtHzExact(liveHz)}
            </span>
          </div>
          <span className="text-right font-mono text-sm text-muted">
            {fmtSpeed(id, liveSpeed)} {info.speedUnit}
          </span>
          <RateGauge setHz={hz} liveHz={Math.abs(liveHz)} />
        </div>
      </div>
    </section>
  );
}

function fmtPeriod(us: number): string {
  if (us >= 1000) return `${(us / 1000).toFixed(us >= 100_000 ? 0 : 2)} ms`;
  return `${us.toFixed(us >= 100 ? 0 : 2)} µs`;
}

/** Exact rate with thousands separators, e.g. "125 000 Hz". */
function fmtHzExact(hz: number): string {
  const v = Math.round(Math.abs(hz));
  return `${v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u2009")} Hz`;
}

function fmtSpeed(id: AxisId, v: number): string {
  if (id === "a") return v.toFixed(v >= 100 ? 0 : 1);
  return v.toFixed(v >= 100 ? 1 : 2);
}

function Segmented({
  options,
  value,
  onChange,
}: {
  options: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="flex rounded-xl border border-border bg-bg p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          onClick={() => onChange(o.id)}
          className={`min-w-20 flex-1 rounded-lg px-3 py-2 text-base font-semibold transition-colors ${
            o.id === value ? "bg-accent text-bg" : "text-muted active:bg-surface-2"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// --- Visuals -----------------------------------------------------------------

/** Log scale 10 Hz … 200 kHz: low rates stay visible next to the maximum. */
const GAUGE_MIN = 10;
const gaugePos = (hz: number) =>
  hz <= GAUGE_MIN ? 0 : Math.min(1, Math.log10(hz / GAUGE_MIN) / Math.log10(MAX_HZ / GAUGE_MIN));

function RateGauge({ setHz, liveHz }: { setHz: number; liveHz: number }) {
  const ticks = [100, 1000, 10_000, 100_000];
  const labels = [100, 1000, 10_000];
  return (
    <div className="flex flex-col gap-1">
      <div className="relative h-4 overflow-hidden rounded-full bg-surface-2">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-ok transition-[width] duration-100"
          style={{ width: `${gaugePos(liveHz) * 100}%` }}
        />
        {ticks.map((t) => (
          <div
            key={t}
            className="absolute inset-y-0 w-px bg-border"
            style={{ left: `${gaugePos(t) * 100}%` }}
          />
        ))}
        {/* Set value marker */}
        <div
          className="absolute -inset-y-0 w-1 -translate-x-1/2 bg-accent"
          style={{ left: `${gaugePos(setHz) * 100}%` }}
        />
      </div>
      <div className="relative h-3 font-mono text-[0.5rem] text-muted">
        {labels.map((t) => (
          <span
            key={t}
            className="absolute -translate-x-1/2"
            style={{ left: `${gaugePos(t) * 100}%` }}
          >
            {t >= 1000 ? `${t / 1000}k` : t}
          </span>
        ))}
        <span className="absolute right-0">200k Hz</span>
      </div>
    </div>
  );
}

/** Visual cap: faster rotation would only alias (wagon-wheel effect). */
const MAX_VISUAL_RPS = 2.5;

/** Motor face that turns with the live output (direction and speed). */
function Rotor({ hz, stepsPerRev, active }: { hz: number; stepsPerRev: number; active: boolean }) {
  const g = useRef<SVGGElement>(null);
  const rate = useRef(0);
  const rps = stepsPerRev > 0 && active ? hz / stepsPerRev : 0;
  const visual = Math.sign(rps) * Math.min(MAX_VISUAL_RPS, Math.abs(rps));
  useEffect(() => {
    rate.current = visual;
  }, [visual]);

  useEffect(() => {
    let angle = 0;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (rate.current !== 0) {
        angle = (angle + rate.current * 360 * dt) % 360;
        g.current?.setAttribute("transform", `rotate(${angle} 50 50)`);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const color = active ? "var(--color-ok)" : "var(--color-muted)";
  return (
    <svg viewBox="0 0 100 100" className="h-32 w-32 shrink-0">
      {/* Flange with mounting holes */}
      <rect x="4" y="4" width="92" height="92" rx="12" fill="var(--color-surface-2)" />
      {[
        [16, 16],
        [84, 16],
        [16, 84],
        [84, 84],
      ].map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="4" fill="var(--color-bg)" />
      ))}
      <circle cx="50" cy="50" r="34" fill="var(--color-bg)" stroke="var(--color-border)" strokeWidth="2" />
      <g ref={g}>
        {/* Shaft with a key flat, so the rotation is visible */}
        <circle cx="50" cy="50" r="22" fill="none" stroke={color} strokeWidth="3" strokeDasharray="10 7" />
        <circle cx="50" cy="50" r="10" fill={color} />
        <rect x="47" y="22" width="6" height="18" rx="2" fill={color} />
      </g>
    </svg>
  );
}

// --- Unlock panel (locked state) ---------------------------------------------

function UnlockPanel({ estop, onUnlock }: { estop: boolean; onUnlock: () => void }) {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="flex w-full max-w-[44rem] flex-col gap-5 rounded-3xl border-2 border-warning bg-surface p-7">
        <div className="flex items-center gap-4">
          <span className="text-5xl" aria-hidden>
            ⚠️
          </span>
          <div>
            <h2 className="text-2xl font-bold text-warning">Decouple the motors first</h2>
            <p className="text-base text-text">
              The motors will turn freely. Disconnect the X and A motor shafts
              (couplings / belts) from the machine before you continue.
            </p>
          </div>
        </div>
        <ul className="flex list-disc flex-col gap-1 pl-8 text-sm text-muted">
          <li>Pulses go out only while you HOLD the pendant Enable button.</li>
          <li>Leaving this tab or pressing the E-stop locks the test again.</li>
          <li>Afterwards X has to be homed and A zeroed again.</li>
        </ul>
        {estop ? (
          <p className="rounded-2xl border-2 border-danger bg-danger/15 p-5 text-center text-xl font-bold text-danger">
            E-STOP pressed — release it to unlock
          </p>
        ) : (
          <SwipeToUnlock label="slide to unlock" onUnlock={onUnlock} />
        )}
      </div>
    </div>
  );
}

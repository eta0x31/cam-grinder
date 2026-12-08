"use client";

import { useEffect, useRef, useState } from "react";
import { SevenSegment } from "@/components/machine/SevenSegment";
import { Numpad } from "@/components/ui/Numpad";
import type { Axis, MachineController } from "@/lib/machine/useMachine";
import type { MachineConfig } from "@/lib/types";
import type { SaveInfo } from "@/lib/useConfig";
import {
  type PendantMultiplier,
  postMotion,
  useMotion,
  useMpgCapture,
  usePendant,
} from "@/lib/useMpg";

/**
 * Acceleration test (Settings > Acceleration test): find the highest safe
 * acceleration of one axis on the real machine (gearing + moving mass).
 *
 * Flow: pick the axis → move to position A with the handwheel → move to B →
 * the axis shuttles A ⇄ B while the pendant Enable button is HELD. The
 * handwheel then changes the acceleration live, starting from the axis limit
 * in the machine settings. Releasing Enable brakes inside the A–B span.
 *
 * The moves run in the normal machine model (useMachine) and are streamed to
 * motiond; the daemon's safety limits for the axis are raised to the test
 * values meanwhile and restored once the axis stands still again.
 */

type Stage = "axis" | "teachA" | "teachB" | "run";

const INFO: Record<Axis, { label: string; sub: string; unit: string }> = {
  x: { label: "X", sub: "wheel feed", unit: "mm" },
  a: { label: "A", sub: "cam rotation", unit: "°" },
};

/** Handwheel step per detent while teaching the positions (×1 / ×10 / ×100). */
const TEACH_STEP: Record<Axis, Record<PendantMultiplier, number>> = {
  x: { 1: 0.01, 10: 0.1, 100: 1 },
  a: { 1: 0.1, 10: 1, 100: 10 },
};
/** Minimum distance between A and B. */
const MIN_SPAN: Record<Axis, number> = { x: 0.5, a: 2 };

interface AccelTestProps {
  config: MachineConfig | null;
  machine: MachineController;
  onSaveConfig: (config: MachineConfig, info?: SaveInfo) => Promise<MachineConfig>;
}

export function AccelTest({ config, machine, onSaveConfig }: AccelTestProps) {
  const pendant = usePendant();
  const motion = useMotion();
  const { state } = machine;
  const [stage, setStage] = useState<Stage>("axis");
  const [axis, setAxis] = useState<Axis>("x");
  const [posA, setPosA] = useState(0);
  const [posB, setPosB] = useState(0);
  const [accel, setAccel] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [edit, setEdit] = useState<"accel" | "speed" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [live, setLive] = useState({ pos: 0, vel: 0, strokes: 0 });

  const estop = state.estop != null || !pendant.estopOk;
  const info = INFO[axis];
  const cfgAxis = config?.axes[axis];

  // Live position / velocity of the selected axis.
  const { getAxisMotion } = machine;
  useEffect(() => {
    const id = setInterval(() => setLive(getAxisMotion(axis)), 50);
    return () => clearInterval(id);
  }, [axis, getAxisMotion]);

  // E-stop: the machine drops the test; start over at the axis choice.
  if (estop && stage !== "axis") setStage("axis");

  // --- Test lifecycle ---------------------------------------------------------
  const running = stage === "run";
  const { startAccelTest, updateAccelTest } = machine;
  const params = useRef({ axis, posA, posB, speed, accel });
  useEffect(() => {
    params.current = { axis, posA, posB, speed, accel };
  });
  const machineRef = useRef(machine);
  useEffect(() => {
    machineRef.current = machine;
  });
  useEffect(() => {
    if (!running) return;
    const p = params.current;
    if (!startAccelTest({ axis: p.axis, a: p.posA, b: p.posB, speed: p.speed, accel: p.accel, run: false })) {
      setStage("axis");
      return;
    }
    overrideGen++;
    const m = machineRef.current;
    return () => endTest(m, p.axis);
  }, [running, startAccelTest]);

  // Speed / acceleration changes: machine model + daemon limits.
  useEffect(() => {
    if (!running) return;
    updateAccelTest({ speed, accel });
    void postMotion({ limits: { axis, speed, accel } });
  }, [running, axis, speed, accel, updateAccelTest]);

  // Hold-to-run: Enable held (and no E-stop) = shuttle, released = brake.
  const run = running && pendant.present && pendant.enable && !estop;
  useEffect(() => {
    if (running) updateAccelTest({ run });
  }, [running, run, updateAccelTest]);

  // --- Handwheel ---------------------------------------------------------------
  const accelBase = stepBase(cfgAxis?.maxAccel ?? 100);
  useMpgCapture(true, (detents) => {
    if (stage === "teachA" || stage === "teachB") {
      machine.nudge(axis, detents * TEACH_STEP[axis][pendant.multiplier], "handwheel");
    } else if (stage === "run") {
      const step = accelBase * pendant.multiplier;
      setAccel((v) => Math.max(accelBase, roundTo(v + detents * step, accelBase)));
    }
  });

  // --- Stages -----------------------------------------------------------------
  const chooseAxis = (a: Axis) => {
    setAxis(a);
    setSaved(null);
    setStage("teachA");
  };

  const startRun = () => {
    if (!cfgAxis) return;
    setAccel(cfgAxis.maxAccel);
    setSpeed(cfgAxis.maxSpeed);
    setSaved(null);
    setStage("run");
  };

  const saveAccel = async () => {
    if (!config) return;
    const v = roundTo(accel, accelBase);
    await onSaveConfig({
      ...config,
      axes: { ...config.axes, [axis]: { ...config.axes[axis], maxAccel: v } },
    }, {
      comment: `Acceleration test: ${info.label} max acceleration ${fmt(v)} ${info.unit}/s²`,
      source: "accel-test",
    });
    setSaved(`${fmt(v)} ${info.unit}/s² saved as ${info.label} max acceleration`);
  };

  if (stage === "axis") {
    const xBlock = estop
      ? "E-stop active"
      : motion.present && !state.homed
        ? "Home X first (Set up machine)"
        : null;
    const aBlock = estop ? "E-stop active" : motion.present && !motion.aEnabled ? "A driver is off" : null;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-6">
        <div className="text-center">
          <h2 className="text-2xl font-bold">Acceleration test — choose the axis</h2>
          <p className="text-sm text-muted">
            The axis will shuttle between two positions you set with the handwheel.
            The motors stay coupled to the machine.
          </p>
        </div>
        <div className="grid w-full max-w-[46rem] grid-cols-2 gap-4">
          {(["x", "a"] as const).map((a) => {
            const block = a === "x" ? xBlock : aBlock;
            return (
              <button
                key={a}
                type="button"
                disabled={block != null}
                onClick={() => chooseAxis(a)}
                className="flex flex-col items-center gap-2 rounded-3xl border-2 border-border bg-surface p-8 transition-colors active:border-accent active:bg-surface-2 disabled:opacity-40"
              >
                <span className="text-6xl font-bold">{INFO[a].label}</span>
                <span className="text-base text-muted">{INFO[a].sub}</span>
                <span className="text-sm text-muted">
                  limit now: {fmt(config?.axes[a].maxAccel ?? 0)} {INFO[a].unit}/s²
                </span>
                {block && <span className="text-sm font-semibold text-warning">{block}</span>}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (stage === "teachA" || stage === "teachB") {
    const isA = stage === "teachA";
    const span = Math.abs(live.pos - posA);
    const tooClose = !isA && span < MIN_SPAN[axis];
    return (
      <div className="flex h-full flex-col items-center justify-center gap-5">
        <StepDots step={isA ? 1 : 2} />
        <div className="text-center">
          <h2 className="text-3xl font-bold">
            Move {info.label} to position <span className="text-accent">{isA ? "A" : "B"}</span>
          </h2>
          <p className="text-base text-muted">
            Use the handwheel ({fmt(TEACH_STEP[axis][pendant.multiplier])} {info.unit} per detent).
            Choose a position the axis can safely reach at full speed.
          </p>
        </div>
        <div className="relative flex items-center gap-4 rounded-2xl bg-bg px-8 py-5 ring-2 ring-accent">
          <span className="absolute -top-2.5 left-4 rounded-md bg-accent px-1.5 py-0.5 text-[0.55rem] leading-none font-bold tracking-wider text-bg">
            MPG
          </span>
          <span className="text-3xl font-bold">{info.label}</span>
          <SevenSegment value={live.pos.toFixed(axis === "x" ? 3 : 2)} className="h-16" />
          <span className="font-mono text-xl text-muted">{info.unit}</span>
        </div>
        {!isA && (
          <p className={`text-sm ${tooClose ? "text-warning" : "text-muted"}`}>
            A = {fmt(posA)} {info.unit} · distance {fmt(span)} {info.unit}
            {tooClose && ` — at least ${MIN_SPAN[axis]} ${info.unit} needed`}
          </p>
        )}
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => setStage(isA ? "axis" : "teachA")}
            className="rounded-xl border border-border bg-surface-2 px-6 py-3 text-lg font-semibold active:bg-accent active:text-bg"
          >
            ← Back
          </button>
          <button
            type="button"
            disabled={tooClose || state.moving}
            onClick={() => {
              if (isA) {
                setPosA(live.pos);
                setStage("teachB");
              } else {
                setPosB(live.pos);
                startRun();
              }
            }}
            className="rounded-xl bg-accent px-8 py-3 text-lg font-bold text-bg active:bg-accent-strong disabled:opacity-40"
          >
            ✓ Set {isA ? "A" : "B"} here
          </button>
        </div>
      </div>
    );
  }

  // --- Run stage ---------------------------------------------------------------
  const lo = Math.min(posA, posB);
  const hi = Math.max(posA, posB);
  const dist = hi - lo;
  const vPeak = Math.min(speed, Math.sqrt(accel * dist));
  const reachesSpeed = vPeak >= speed - 1e-9;
  const strokeTime = reachesSpeed ? dist / speed + speed / accel : 2 * Math.sqrt(dist / accel);
  const changed = cfgAxis != null && Math.abs(accel - cfgAxis.maxAccel) > 1e-9;
  const runningNow = run;

  return (
    <div className="flex h-full flex-col gap-3">
      <div
        className={`flex shrink-0 items-center gap-3 rounded-xl border px-4 py-1.5 ${
          runningNow ? "motor-test-pulse border-ok bg-ok/15 text-ok" : "border-border bg-surface text-muted"
        }`}
      >
        <span className="text-base font-semibold">
          {runningNow
            ? `▶ SHUTTLING ${info.label} — release Enable to stop`
            : pendant.present
              ? "Hold ENABLE on the pendant to shuttle A ⇄ B"
              : "Pendant not connected — the test cannot run"}
        </span>
        <span className="ml-auto font-mono text-sm">strokes {live.strokes}</span>
        <span
          className={`rounded-lg border px-3 py-1 font-mono text-sm font-bold ${
            pendant.enable ? "border-ok bg-ok text-bg" : "border-border text-muted"
          }`}
        >
          ENABLE
        </span>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[1.1fr_1fr] gap-3">
        {/* Acceleration (handwheel) */}
        <section className="relative flex flex-col gap-3 rounded-2xl border border-accent bg-surface p-4 ring-2 ring-accent">
          <span className="absolute -top-2.5 left-4 rounded-md bg-accent px-1.5 py-0.5 text-[0.55rem] leading-none font-bold tracking-wider text-bg">
            MPG · {fmt(accelBase * pendant.multiplier)} {info.unit}/s² / detent
          </span>
          <div className="flex items-baseline gap-3">
            <span className="text-3xl font-bold">{info.label}</span>
            <span className="text-sm font-semibold uppercase tracking-wide text-muted">
              Acceleration
            </span>
          </div>
          <button
            type="button"
            onClick={() => setEdit("accel")}
            className="flex items-center justify-center gap-3 rounded-xl bg-bg px-3 py-4 active:bg-surface-2"
          >
            <SevenSegment value={fmt(accel)} className="h-16" />
            <span className="font-mono text-lg text-muted">{info.unit}/s²</span>
          </button>
          <AccelGauge accel={accel} limit={cfgAxis?.maxAccel ?? accel} unit={info.unit} />
          <div className="mt-auto flex flex-col gap-2">
            {saved ? (
              <p className="text-sm text-ok">✓ {saved}</p>
            ) : (
              <button
                type="button"
                disabled={!changed}
                onClick={() => void saveAccel()}
                className="rounded-xl bg-accent px-4 py-3 text-lg font-bold text-bg active:bg-accent-strong disabled:opacity-40"
              >
                Save {fmt(accel)} {info.unit}/s² as {info.label} max acceleration
              </button>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setStage("teachA")}
                className="flex-1 rounded-xl border border-border bg-surface-2 px-4 py-2.5 text-base font-semibold active:bg-accent active:text-bg"
              >
                New positions
              </button>
              <button
                type="button"
                onClick={() => setStage("axis")}
                className="flex-1 rounded-xl border border-border bg-surface-2 px-4 py-2.5 text-base font-semibold active:bg-accent active:text-bg"
              >
                Other axis
              </button>
            </div>
          </div>
        </section>

        {/* Motion */}
        <section className="flex min-h-0 flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
          <ShuttleTrack lo={lo} hi={hi} posA={posA} posB={posB} pos={live.pos} unit={info.unit} />
          <div className="grid grid-cols-2 gap-2">
            <Stat label="Speed now" value={`${fmt(Math.abs(live.vel))} ${info.unit}/s`} />
            <button
              type="button"
              onClick={() => setEdit("speed")}
              className="flex flex-col rounded-xl border border-border bg-bg px-3 py-2 text-left active:bg-surface-2"
            >
              <span className="text-xs text-muted">Speed limit (tap)</span>
              <span className="font-mono text-lg">
                {fmt(speed)} {info.unit}/s
                {axis === "a" && <span className="text-sm text-muted"> · {fmt(speed / 6)} rpm</span>}
              </span>
            </button>
            <Stat
              label="Peak speed per stroke"
              value={`${fmt(vPeak)} ${info.unit}/s`}
              note={reachesSpeed ? "reaches the speed limit" : "acceleration-limited"}
            />
            <Stat label="Stroke time" value={`${strokeTime.toFixed(2)} s`} note={`distance ${fmt(dist)} ${info.unit}`} />
          </div>
          <VelocityBar vel={live.vel} max={speed} />
        </section>
      </div>

      {edit && (
        <Numpad
          title={`${info.label} axis — test ${edit === "accel" ? "acceleration" : "speed limit"}`}
          unit={edit === "accel" ? `${info.unit}/s²` : `${info.unit}/s`}
          initialValue={edit === "accel" ? accel : speed}
          allowDecimal
          onCancel={() => setEdit(null)}
          onConfirm={(v) => {
            const which = edit;
            setEdit(null);
            if (!(v > 0)) return;
            if (which === "accel") setAccel(v);
            else setSpeed(v);
          }}
        />
      )}
    </div>
  );
}

/**
 * Stop the shuttle, and only once the axis stands still (and the daemon's
 * buffer has played out) put the daemon's limits back to config.yaml —
 * restoring them mid-brake would make its limiter overshoot.
 */
let overrideGen = 0;

function endTest(machine: MachineController, axis: Axis) {
  machine.stopAccelTest();
  const gen = overrideGen;
  const t0 = performance.now();
  const poll = setInterval(() => {
    const still = Math.abs(machine.getAxisMotion(axis).vel) < 1e-9;
    if (still || performance.now() - t0 > 15_000) {
      clearInterval(poll);
      setTimeout(() => {
        // A new test started meanwhile: it owns the override now.
        if (gen === overrideGen) void postMotion({ limits: { axis, reset: true } });
      }, 600);
    }
  }, 100);
}

/** Wheel / rounding step: one decade below the axis limit (≥ 0.1). */
function stepBase(limit: number): number {
  return Math.max(0.1, 10 ** (Math.floor(Math.log10(Math.max(limit, 1e-6))) - 1));
}

function roundTo(v: number, step: number): number {
  return Math.round(v / step) * step;
}

function fmt(v: number): string {
  const a = Math.abs(v);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1).replace(/\.0$/, "");
  return v.toFixed(2).replace(/\.?0+$/, "") || "0";
}

function StepDots({ step }: { step: 1 | 2 }) {
  return (
    <div className="flex items-center gap-3 text-sm font-semibold">
      {["Position A", "Position B", "Shuttle"].map((l, i) => (
        <span key={l} className="flex items-center gap-2">
          <span
            className={`flex h-7 w-7 items-center justify-center rounded-full ${
              i + 1 < step ? "bg-ok text-bg" : i + 1 === step ? "bg-accent text-bg" : "bg-surface-2 text-muted"
            }`}
          >
            {i + 1 < step ? "✓" : i + 1}
          </span>
          <span className={i + 1 === step ? "text-text" : "text-muted"}>{l}</span>
          {i < 2 && <span className="text-muted">—</span>}
        </span>
      ))}
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-col rounded-xl bg-bg px-3 py-2">
      <span className="text-xs text-muted">{label}</span>
      <span className="font-mono text-lg">{value}</span>
      {note && <span className="text-xs text-muted">{note}</span>}
    </div>
  );
}

/** Test acceleration relative to the configured axis limit. */
function AccelGauge({ accel, limit, unit }: { accel: number; limit: number; unit: string }) {
  const max = Math.max(limit * 2, accel * 1.1);
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  const ratio = limit > 0 ? accel / limit : 1;
  return (
    <div className="flex flex-col gap-1">
      <div className="relative h-5 overflow-hidden rounded-full bg-surface-2">
        <div
          className={`absolute inset-y-0 left-0 rounded-full ${ratio > 1 ? "bg-warning" : "bg-ok"}`}
          style={{ width: pct(accel) }}
        />
        <div className="absolute inset-y-0 w-1 -translate-x-1/2 bg-text" style={{ left: pct(limit) }} />
      </div>
      <div className="flex justify-between font-mono text-xs text-muted">
        <span>0</span>
        <span>
          {Math.round(ratio * 100)} % of the current limit ({fmt(limit)} {unit}/s²)
        </span>
      </div>
    </div>
  );
}

/** A–B span with the axis moving between the two markers. */
function ShuttleTrack({
  lo,
  hi,
  posA,
  posB,
  pos,
  unit,
}: {
  lo: number;
  hi: number;
  posA: number;
  posB: number;
  pos: number;
  unit: string;
}) {
  const span = Math.max(hi - lo, 1e-9);
  const at = (v: number) => `${4 + Math.max(0, Math.min(1, (v - lo) / span)) * 92}%`;
  return (
    <div className="flex flex-col gap-1">
      <div className="relative h-16 rounded-xl bg-bg">
        <div className="absolute inset-x-[4%] top-1/2 h-1 -translate-y-1/2 rounded bg-surface-2" />
        {[
          { v: posA, l: "A" },
          { v: posB, l: "B" },
        ].map((m) => (
          <div key={m.l} className="absolute top-1 bottom-1 -translate-x-1/2" style={{ left: at(m.v) }}>
            <div className="mx-auto h-full w-0.5 bg-accent" />
            <span className="absolute -top-0.5 left-1.5 text-sm font-bold text-accent">{m.l}</span>
          </div>
        ))}
        <div
          className="absolute top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-lg bg-ok"
          style={{ left: at(pos) }}
        />
      </div>
      <div className="flex justify-between font-mono text-xs text-muted">
        <span>
          {fmt(lo)} {unit}
        </span>
        <span>
          {fmt(pos)} {unit}
        </span>
        <span>
          {fmt(hi)} {unit}
        </span>
      </div>
    </div>
  );
}

/** Signed velocity, centered bar (left = towards the lower position). */
function VelocityBar({ vel, max }: { vel: number; max: number }) {
  const f = Math.max(-1, Math.min(1, max > 0 ? vel / max : 0));
  return (
    <div className="mt-auto flex flex-col gap-1">
      <span className="text-xs text-muted">Velocity</span>
      <div className="relative h-4 rounded-full bg-surface-2">
        <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
        <div
          className="absolute inset-y-0 rounded-full bg-accent"
          style={f >= 0 ? { left: "50%", width: `${f * 50}%` } : { right: "50%", width: `${-f * 50}%` }}
        />
      </div>
    </div>
  );
}

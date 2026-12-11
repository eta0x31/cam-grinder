"use client";

import { useEffect, useRef } from "react";
import { XAxisGraph } from "@/components/machine/XAxisGraph";
import { Button } from "@/components/ui/Button";
import type {
  MachineController,
  MachineState,
  RotationDir,
} from "@/lib/machine/useMachine";

interface StepGrindProps {
  machine: MachineController;
  /** Whether the machine is ready to start (X homed + wheel + A zero + profile, no E-stop). */
  canStart: boolean;
}

/**
 * Grind tab — a small state machine:
 *  - idle:      cam rotation direction (CW / CCW) + ▶ Start synchronous
 *               rotation (or the pendant's Enable button)
 *  - approach:  the cam turns and the wheel follows the profile; touch off
 *               with rotation speed + Feed X (top right), then ✓ Confirm
 *               (or the pendant's Enable button) → auto-feed stage.
 *  - auto feed: starts PAUSED, rotation speed + Infeed / rev top right.
 *               Progress card + ▶/⏸ toggle (Enable does the same) +
 *               Stop & Retract. At final size the toggle disappears and the
 *               finishing passes are counted, open-ended: the operator listens
 *               and ends them with Enable (or Stop & retract).
 *  - stopping:  retract status (2 mm synced lift → cam stops → X to the park
 *               position just before the end stop; X stays homed)
 *  - complete:  result, then idle again
 *
 * The X-axis speed / acceleration graphs are only shown while the synchronous
 * motion is running.
 */
export function StepGrind({ machine, canStart }: StepGrindProps) {
  const {
    state,
    startGrind,
    enterAutoFeed,
    setAutoFeed,
    stopGrind,
    armGrind,
    setRotationDir,
  } = machine;

  // Arm the stock / position once when the tab is first opened.
  const armed = useRef(false);
  useEffect(() => {
    if (!armed.current) {
      armed.current = true;
      armGrind();
    }
  }, [armGrind]);

  // `complete` falls back to the idle view (Start rotation shown again); the
  // start handler re-arms the blank first so a new grind can begin.
  const grindState: "idle" | "approach" | "autofeed" | "stopping" =
    state.complete
      ? "idle"
      : state.retracting
        ? "stopping"
        : state.autoFeedStage || state.atFinalSize
          ? "autofeed"
          : state.rotating
            ? "approach"
            : "idle";

  const synchronized = state.rotating;
  const showOffset = state.wheelRadiusMm != null && synchronized;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {grindState === "idle" && (
        <>
          {state.complete && (
            <p className="rounded-xl border border-ok/50 bg-ok/10 p-3 text-center text-sm font-semibold text-ok">
              ✓ Grind complete — wheel retracted.
            </p>
          )}
          <p className="text-sm text-muted">
            Start the synchronous rotation: the cam turns and the wheel follows
            the profile. Press the button or Enable on the pendant. Touch off
            with Feed X (top right), then confirm to continue to the auto feed.
          </p>
          <RotationDirPicker value={state.rotationDir} onChange={setRotationDir} />
          <Button
            variant="primary"
            className="w-full"
            disabled={!canStart}
            onClick={startGrind}
          >
            ▶ Start synchronous rotation
          </Button>
          {!canStart && (
            <p className="text-xs text-muted">
              Home X, dress the wheel, zero A and load a cam profile first.
            </p>
          )}
        </>
      )}

      {grindState === "approach" && (
        <>
          <p className="text-sm text-muted">
            {state.approaching
              ? "Wheel travelling to the grind position…"
              : "Touch off: set the rotation speed and bring the wheel to the blank with Feed X (top right) — handwheel selector X = Feed X, A = rotation speed. Confirm (or press Enable) to continue to the auto feed."}
          </p>
          <Button
            variant="primary"
            className="w-full"
            disabled={state.approaching}
            onClick={enterAutoFeed}
          >
            ✓ Confirm — continue to auto feed
          </Button>
          <StopButton onStop={stopGrind} />
        </>
      )}

      {grindState === "autofeed" && (
        <>
          <GrindProgressCard state={state} />
          {/* Side by side, so the X-axis graphs still fit below. The auto feed
              toggle disappears once the final size is reached. */}
          <div className="flex gap-3">
            {!state.atFinalSize && (
              <Button
                variant={state.autoFeed ? "secondary" : "primary"}
                className="flex-1"
                disabled={state.approaching}
                onClick={() => setAutoFeed(!state.autoFeed)}
              >
                {state.autoFeed ? "⏸ Pause auto feed" : "▶ Start auto feed"}
              </Button>
            )}
            <StopButton onStop={stopGrind} className="flex-1" />
          </div>
        </>
      )}

      {grindState === "stopping" && (
        <>
          <div className="rounded-xl border border-warning/50 bg-warning/10 p-4 text-center text-sm font-semibold text-warning">
            {state.moving
              ? "Cam stopped — moving to the park position…"
              : state.aMoving
                ? "Turning the cam back to A 0°…"
                : state.braking
                ? "Stopping the cam rotation…"
                : "Lifting the wheel off 2 mm (synchronized)…"}
          </div>
          <StopButton onStop={stopGrind} disabled />
        </>
      )}

      {/* Live readouts, pinned to the bottom of the card */}
      <div className="mt-auto flex flex-col gap-3 pt-2">
        {showOffset && (
          <div className="flex items-center justify-between rounded-xl bg-surface-2 px-4 py-2 font-mono text-sm tabular-nums">
            <span className="text-muted">Material offset</span>
            <span>{state.offsetMm.toFixed(3)} mm</span>
          </div>
        )}
        {synchronized && <XAxisGraph machine={machine} />}
      </div>
    </div>
  );
}

function StopButton({
  onStop,
  disabled = false,
  className = "w-full",
}: {
  onStop: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Button
      variant="danger"
      className={className}
      disabled={disabled}
      onClick={onStop}
    >
      ⏹ Stop &amp; retract
    </Button>
  );
}

function GrindProgressCard({ state }: { state: MachineState }) {
  const pct = Math.round(state.grindProgress * 100);
  const finished = state.atFinalSize;
  const title = state.approaching
    ? "Approaching…"
    : finished
      ? `Finishing passes: ${state.finishingPasses}`
      : state.autoFeed
        ? "Grinding…"
        : "Auto feed paused";
  const status = finished
    ? "At final size — press Enable once the wheel stops cutting"
    : state.autoFeed
      ? "Automatic infeed"
      : "Play or Enable starts the infeed";

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-border bg-surface-2 p-4">
      <div className="flex items-center justify-between">
        <span className="text-base font-semibold">
          {title}
        </span>
        <span className="font-mono text-lg tabular-nums">{pct}%</span>
      </div>

      <div className="h-4 w-full overflow-hidden rounded-full bg-bg">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ${
            finished ? "bg-ok" : "bg-accent"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-sm text-muted">
        <span>{status}</span>
        {!finished && (
          <span className="font-mono tabular-nums">
            ETA {formatEta(state.etaSec)}
          </span>
        )}
      </div>
    </div>
  );
}

function formatEta(sec: number | null): string {
  if (sec == null) return "—";
  if (sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Cam rotation direction (as seen in the machine view), chosen before the
 * synchronous rotation starts; fixed while the cam turns.
 */
function RotationDirPicker({
  value,
  onChange,
}: {
  value: RotationDir;
  onChange: (dir: RotationDir) => void;
}) {
  const options: { dir: RotationDir; icon: string; label: string }[] = [
    { dir: "cw", icon: "↻", label: "Clockwise" },
    { dir: "ccw", icon: "↺", label: "Counter-clockwise" },
  ];
  return (
    <section className="flex flex-col gap-1">
      <span className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">
        Cam rotation
      </span>
      <div className="flex gap-3" role="radiogroup" aria-label="Cam rotation direction">
        {options.map((o) => {
          const selected = value === o.dir;
          return (
            <Button
              key={o.dir}
              variant="secondary"
              role="radio"
              aria-checked={selected}
              className={`flex-1 ${selected ? "border-accent bg-accent/15 text-accent ring-2 ring-accent" : "text-muted"}`}
              onClick={() => onChange(o.dir)}
            >
              <span className="text-2xl leading-none">{o.icon}</span>
              {o.label}
            </Button>
          );
        })}
      </div>
    </section>
  );
}

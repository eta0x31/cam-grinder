"use client";

import { useEffect, useRef, useState } from "react";
import { XAxisGraph } from "@/components/machine/XAxisGraph";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Numpad } from "@/components/ui/Numpad";
import { Segmented } from "@/components/ui/Segmented";
import type {
  MachineController,
  MachineState,
  RotationDir,
  SpeedMode,
} from "@/lib/machine/useMachine";

interface StepGrindProps {
  machine: MachineController;
  /** Whether the machine is ready to start (X homed + wheel + A zero + profile, no E-stop). */
  canStart: boolean;
}

/**
 * Grind tab — a small state machine:
 *  - idle:      cam rotation direction (CW / CCW), speed mode (constant
 *               rotation / constant cutting speed) + ▶ Start synchronous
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
    setSpeedMode,
    setOffset,
  } = machine;
  const [offsetEdit, setOffsetEdit] = useState(false);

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
  // A typed offset moves the wheel (program profile); not while it retracts,
  // still approaches, or once the final size is reached.
  const offsetEditable =
    showOffset && !state.retracting && !state.approaching && !state.atFinalSize;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {grindState === "idle" && (
        <>
          {state.complete && (
            <p className="flex items-center justify-center gap-2 rounded-xl border border-ok/50 bg-ok/10 px-4 py-3 text-sm font-semibold text-ok">
              <Icon name="check" />
              Grind complete — wheel retracted
            </p>
          )}
          <p className="text-sm text-muted">
            Start the synchronous rotation: the cam turns and the wheel follows
            the profile. Press the button or Enable on the pendant. Touch off
            with Feed X (top right), then confirm to continue to the auto feed.
          </p>
          <RotationDirPicker value={state.rotationDir} onChange={setRotationDir} />
          <SpeedModePicker value={state.speedMode} onChange={setSpeedMode} />
          <Button
            variant="primary"
            className="w-full"
            icon="play"
            disabled={!canStart}
            onClick={startGrind}
          >
            Start synchronous rotation
          </Button>
          {!canStart && (
            <p className="text-sm text-muted">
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
          {/* Side by side (like the auto-feed stage), so the tab never scrolls. */}
          <div className="flex gap-4">
            <Button
              variant="primary"
              className="flex-1"
              icon="check"
              disabled={state.approaching}
              onClick={enterAutoFeed}
            >
              Confirm
            </Button>
            <StopButton onStop={stopGrind} className="flex-1" />
          </div>
        </>
      )}

      {grindState === "autofeed" && (
        <>
          <GrindProgressCard state={state} />
          {/* Side by side, so the X-axis graphs still fit below. The auto feed
              toggle disappears once the final size is reached. */}
          <div className="flex gap-4">
            {!state.atFinalSize && (
              <Button
                variant={state.autoFeed ? "secondary" : "primary"}
                className="flex-1"
                icon={state.autoFeed ? "pause" : "play"}
                disabled={state.approaching}
                onClick={() => setAutoFeed(!state.autoFeed)}
              >
                {state.autoFeed ? "Pause auto feed" : "Start auto feed"}
              </Button>
            )}
            <StopButton onStop={stopGrind} className="flex-1" />
          </div>
        </>
      )}

      {grindState === "stopping" && (
        <>
          <div className="flex items-center justify-center gap-2 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm font-semibold text-warning">
            <Icon name="spinner" />
            {state.moving
              ? "Cam stopped — moving to the park position…"
              : state.aMoving
                ? "Turning the cam back to A 0°…"
                : state.braking
                ? "Stopping the cam rotation…"
                : "Lifting the wheel off (synchronized)…"}
          </div>
          <StopButton onStop={stopGrind} disabled />
        </>
      )}

      {/* Live readouts, pinned to the bottom of the card */}
      <div className="mt-auto flex flex-col gap-3 pt-2">
        {/* Material offset + cutting speed side by side (label above value),
            so the tab never scrolls. */}
        {(showOffset ||
          (synchronized && state.surfaceSpeedMmps != null)) && (
          <div className="grid grid-cols-2 gap-4">
            {showOffset && (
              <button
                type="button"
                disabled={!offsetEditable}
                onClick={() => setOffsetEdit(true)}
                className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-surface-2 px-4 py-2.5 text-left transition-colors active:bg-bg"
              >
                <span className="truncate text-sm text-muted">Material offset</span>
                <span className="font-mono text-base tabular-nums">
                  {state.offsetMm.toFixed(3)}{" "}
                  <span className="text-sm text-muted">mm</span>
                </span>
              </button>
            )}
            {synchronized && state.surfaceSpeedMmps != null && (
              <div className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-surface-2 px-4 py-2.5">
                <span className="truncate text-sm text-muted">
                  Cutting speed
                  {state.ccsHeld != null && state.ccsHeld < 1
                    ? ` · held ${Math.round(state.ccsHeld * 100)} %`
                    : ""}
                </span>
                <span className="font-mono text-base tabular-nums">
                  {state.surfaceSpeedMmps.toFixed(1)}{" "}
                  <span className="text-sm text-muted">mm/s</span>
                </span>
              </div>
            )}
          </div>
        )}
        {synchronized && <XAxisGraph machine={machine} />}
      </div>

      {offsetEdit && (
        <Numpad
          title="Material offset"
          unit="mm"
          initialValue={Number(state.offsetMm.toFixed(3))}
          onCancel={() => setOffsetEdit(false)}
          onConfirm={(v) => {
            setOffset(Math.max(0, v));
            setOffsetEdit(false);
          }}
        >
          {state.autoFeed && (
            <p className="text-sm text-muted">The auto feed pauses; the wheel moves to the new offset.</p>
          )}
        </Numpad>
      )}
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
      icon="stop"
      disabled={disabled}
      onClick={onStop}
    >
      Stop &amp; retract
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
        : state.pausedForFinish
          ? "Roughing done — paused"
          : "Auto feed paused";
  const status = finished
    ? "At final size — press Enable once the wheel stops cutting"
    : state.autoFeed
      ? "Automatic infeed"
      : state.pausedForFinish
        ? "Set rpm / infeed for the finish cut, then Play or Enable"
        : "Play or Enable starts the infeed";

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-border bg-surface-2 p-4">
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-base font-semibold">{title}</span>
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

      <div className="flex items-baseline justify-between gap-4 text-sm text-muted">
        <span className="min-w-0">{status}</span>
        {!finished && (
          <span className="shrink-0 font-mono tabular-nums">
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
  return (
    <section className="flex flex-col gap-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted">
        Cam rotation
      </span>
      <Segmented<RotationDir>
        ariaLabel="Cam rotation direction"
        options={[
          { id: "cw", label: "CW", icon: "rotateCw" },
          { id: "ccw", label: "CCW", icon: "rotateCcw" },
        ]}
        value={value}
        onChange={onChange}
      />
    </section>
  );
}

/**
 * Rotation speed control, chosen before the synchronous rotation starts:
 * constant rotation (CR) or constant cutting speed (CCS — the cutting speed
 * is set in mm/s and the rotation speed follows the profile).
 */
function SpeedModePicker({
  value,
  onChange,
}: {
  value: SpeedMode;
  onChange: (mode: SpeedMode) => void;
}) {
  return (
    <section className="flex flex-col gap-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted">
        Speed control
      </span>
      <Segmented<SpeedMode>
        ariaLabel="Rotation speed control"
        options={[
          { id: "cr", label: "CR" },
          { id: "ccs", label: "CCS" },
        ]}
        value={value}
        onChange={onChange}
      />
      <span className="text-sm text-muted">
        {value === "ccs"
          ? "Constant cutting speed — set in mm/s instead of rpm"
          : "Constant rotation — the cam turns at the set rpm"}
      </span>
    </section>
  );
}

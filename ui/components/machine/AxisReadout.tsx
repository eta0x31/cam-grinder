"use client";

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Numpad } from "@/components/ui/Numpad";
import type {
  MachineController,
  NudgeSource,
  NudgeTarget,
} from "@/lib/machine/useMachine";
import {
  reportLimitHit,
  simulatePendant,
  useMpg,
  type PendantAxis,
  type PendantInfo,
} from "@/lib/useMpg";
import type { GrindSettings } from "@/lib/types";
import { JogButton } from "./JogControl";
import { SevenSegment } from "./SevenSegment";

/**
 * What the top-right readout shows:
 *  - "axes":            X and A axis position (default / setup / load).
 *  - "rotation-feed":   rotation speed and manual Feed X (approach stage).
 *  - "rotation-infeed": rotation speed and Infeed / rev (auto-feed stage,
 *                       running or paused).
 */
export type ReadoutMode = "axes" | "rotation-feed" | "rotation-infeed";

/**
 * Unified jog resolution. ONE multiplier (×1 / ×10 / ×100) — the pendant's
 * multiplier switch — sets the step of every row, for the −/+ buttons (tap =
 * one step, hold = accelerating repeat) and the handwheel (one detent = one
 * step) alike:
 *  - decimal rows (mm, deg; shown with 3 decimals): 0.001 · 0.01 · 0.1
 *  - whole-number rows (rpm, cutting speed mm/s, infeed in 1/100 mm):
 *                                                   1 · 10 · 100
 */
const MULTIPLIERS = [1, 10, 100] as const;
/** Axis selector positions, in the order of the icon's detents. */
const AXIS_CYCLE: PendantAxis[] = [null, "X", "A"];
type Multiplier = (typeof MULTIPLIERS)[number];
const DECIMAL_BASE = 0.001;
const INTEGER_BASE = 1;
/** Hold-repeat cap for whole-number rows, in steps per second. */
const VALUE_MAX_STEPS_PER_SEC = 25;

const MIN_RPM = 1;
const MIN_INFEED = 1;
/** Lowest settable cutting speed (mm/s, CCS). */
const MIN_CUT = 1;

/** Every row the jog buttons / handwheel can drive. */
type JogTarget = NudgeTarget | "rpm" | "cut" | "infeed";

interface EditTarget {
  title: string;
  unit?: string;
  value: number;
  allowNegative?: boolean;
  apply: (v: number) => void;
}

interface AxisReadoutProps {
  machine: MachineController;
  /** Pendant switch state (axis selector, multiplier, worklight). */
  pendant: PendantInfo;
  mode: ReadoutMode;
  grind: GrindSettings;
  onGrindChange: Dispatch<SetStateAction<GrindSettings>>;
}

/**
 * DRO-style readout above the machine visualization. Depending on the grind
 * state it shows the X/A axes, or the rotation-speed + feed/infeed controls —
 * each as a seven-segment display flanked by −/+ buttons, tappable to type a
 * value on the numpad.
 */
export function AxisReadout({
  machine,
  pendant,
  mode,
  grind,
  onGrindChange,
}: AxisReadoutProps) {
  const { state, limits } = machine;
  const [edit, setEdit] = useState<EditTarget | null>(null);

  // Rotation-speed cap: grind-rotation motion profile (Settings > Machine),
  // lowered further when the loaded profile would overload the synced X axis.
  const MAX_RPM = Math.max(MIN_RPM, Math.floor(state.maxRpm));
  const rpmLimitNote = {
    rotation: "",
    "x-speed": " · X speed",
    "x-step-rate": " · X step rate",
    "x-accel": " · X accel",
  }[state.rpmLimit];
  // Constant cutting speed: the speed row sets the cutting speed (mm/s)
  // instead of the rpm; the hint shows the highest cutting speed that is held
  // over the whole revolution and the resulting average rpm.
  const ccs = state.speedMode === "ccs";
  const speedTarget: JogTarget = ccs ? "cut" : "rpm";
  const ccsHint = [
    state.ccsConstMaxMmps != null ? `const ≤ ${fmt(state.ccsConstMaxMmps, 1)}` : null,
    state.ccsAvgRpm != null ? `avg ${fmt(state.ccsAvgRpm, 1)} rpm` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // Axis selector + multiplier follow the pendant switches. Without pendant
  // hardware they can be set on screen (tap the icons to cycle); in dev the
  // taps drive the server-side pendant simulation instead.
  const [localAxis, setLocalAxis] = useState<PendantAxis>("X");
  const [localMult, setLocalMult] = useState<Multiplier>(1);
  const hw = pendant.present;
  const mpgAxis = hw ? pendant.axis : localAxis;
  const mult: Multiplier = hw ? pendant.multiplier : localMult;
  const simulate = process.env.NODE_ENV !== "production" && !(hw && !pendant.simulated);
  const switchesEditable = !hw || pendant.simulated;
  const cycleAxis = () => {
    const next = AXIS_CYCLE[(AXIS_CYCLE.indexOf(mpgAxis) + 1) % AXIS_CYCLE.length];
    if (simulate) simulatePendant({ axis: next, multiplier: mult });
    else setLocalAxis(next);
  };
  const cycleMult = () => {
    const next = MULTIPLIERS[(MULTIPLIERS.indexOf(mult) + 1) % MULTIPLIERS.length];
    if (simulate) simulatePendant({ axis: mpgAxis, multiplier: next });
    else setLocalMult(next);
  };

  const stepOf = (t: JogTarget) =>
    (t === "rpm" || t === "cut" || t === "infeed" ? INTEGER_BASE : DECIMAL_BASE) * mult;

  // Latest rpm, also advanced by steps that arrive before the next render so
  // quick handwheel spins / hold repeats are not lost.
  const rpmRef = useRef(state.rpm);
  useEffect(() => {
    rpmRef.current = state.rpm;
  }, [state.rpm]);

  // Latest cutting speed, for the same reason.
  const cutRef = useRef(state.cuttingSpeedMmps);
  useEffect(() => {
    cutRef.current = state.cuttingSpeedMmps;
  }, [state.cuttingSpeedMmps]);

  // Latest infeed, for the same reason.
  const infeedRef = useRef(grind.infeedPerRevHundredthMm);
  useEffect(() => {
    infeedRef.current = grind.infeedPerRevHundredthMm;
  }, [grind.infeedPerRevHundredthMm]);

  /**
   * Apply a signed amount (a whole number of steps) to a row. Returns true
   * when a limit cut it short (soft limit of an axis, min / max of a value).
   */
  const apply = (t: JogTarget, amount: number, source: NudgeSource): boolean => {
    if (machine.state.estop) return false;
    if (t === "rpm") {
      const wanted = Math.round(rpmRef.current) + amount;
      const next = clamp(wanted, MIN_RPM, MAX_RPM);
      rpmRef.current = next;
      machine.setRpm(next);
      return next !== wanted;
    }
    if (t === "cut") {
      const wanted = Math.round(cutRef.current) + amount;
      const next = Math.max(MIN_CUT, wanted);
      cutRef.current = next;
      machine.setCuttingSpeed(next);
      return next !== wanted;
    }
    if (t === "infeed") {
      const wanted = Math.round(infeedRef.current + amount);
      const next = Math.max(MIN_INFEED, wanted);
      infeedRef.current = next;
      onGrindChange((g) => ({ ...g, infeedPerRevHundredthMm: next }));
      return next !== wanted;
    }
    return machine.nudge(t, amount, source);
  };

  // --- Handwheel. Selector off: inactive. In the axes view it moves the
  // selected axis; in the approach stage selector X drives Feed X and selector
  // A the rotation speed (A = the rotary axis); in the auto-feed stage
  // selector X changes the rotation speed and selector A the infeed / rev.
  // A detent blocked by a limit makes the worklight blink.
  const mpgTarget: JogTarget | null =
    mpgAxis == null
      ? null
      : mode === "axes"
        ? mpgAxis === "X"
          ? "x"
          : "a"
        : mode === "rotation-feed"
          ? mpgAxis === "X"
            ? "feed"
            : speedTarget
          : mpgAxis === "X"
            ? speedTarget
            : "infeed";
  useMpg((detents) => {
    if (mpgTarget == null) return;
    if (apply(mpgTarget, detents * stepOf(mpgTarget), "handwheel")) {
      reportLimitHit();
    }
  });

  /** Jog-button props of one row (`onStep` is bound when rendering). */
  const jog = (t: JogTarget, maxRate: number) => ({
    target: t,
    step: stepOf(t),
    maxRate,
    mpgActive: mpgTarget === t,
  });
  const valueRate = (t: JogTarget) => stepOf(t) * VALUE_MAX_STEPS_PER_SEC;

  const rows: RowData[] = [];

  if (mode === "axes") {
    rows.push({
      label: "X axis",
      unit: "mm",
      value: fmt(state.xMm, 3),
      ...jog("x", limits.x.jog.speed),
      jogDisabled: state.moving || state.rotating || state.estop != null,
      onEdit: () =>
        setEdit({
          title: "X position",
          unit: "mm",
          value: state.xMm,
          apply: machine.setX,
        }),
    });
    rows.push({
      label: "A axis",
      unit: "deg",
      value: fmt(state.aDeg, 3),
      ...jog("a", limits.a.jog.speed),
      jogDisabled: state.rotating || state.aMoving || state.estop != null,
      onEdit: () =>
        setEdit({
          title: "A angle",
          unit: "deg",
          value: state.aDeg,
          allowNegative: true,
          apply: machine.setA,
        }),
    });
  } else {
    // Rotation speed — shared by both grind modes. Approach stage: Feed X
    // on top (it is the X axis, like the X row before), rotation below; the
    // auto-feed stage keeps rotation on top (handwheel selector X = rpm).
    const rpmRow: RowData = ccs
      ? {
          label: "Cutting speed",
          hint: ccsHint || undefined,
          unit: "mm/s",
          value: fmt(state.cuttingSpeedMmps, 0),
          ...jog("cut", valueRate("cut")),
          jogDisabled: false,
          onEdit: () =>
            setEdit({
              title: `Cutting speed${ccsHint ? ` (${ccsHint})` : ""}`,
              unit: "mm/s",
              value: Math.round(state.cuttingSpeedMmps),
              apply: (v) => machine.setCuttingSpeed(Math.max(MIN_CUT, Math.round(v))),
            }),
        }
      : {
          label: "Rotation speed",
          hint: `max ${MAX_RPM}${rpmLimitNote}`,
          unit: "rpm",
          value: fmt(state.rpm, 0),
          ...jog("rpm", valueRate("rpm")),
          jogDisabled: false,
          onEdit: () =>
            setEdit({
              title: `Rotation speed (max ${MAX_RPM}${rpmLimitNote})`,
              unit: "rpm",
              value: Math.round(state.rpm),
              apply: (v) => machine.setRpm(clamp(Math.round(v), MIN_RPM, MAX_RPM)),
            }),
        };

    if (mode === "rotation-feed") {
      rows.push({
        label: "Feed X",
        unit: "mm",
        value: fmt(state.offsetMm, 3),
        ...jog("feed", Math.min(limits.feedJogMax, limits.x.jog.speed)),
        jogDisabled: state.retracting || state.complete,
        onEdit:
          state.retracting || state.complete
            ? undefined
            : () =>
                setEdit({
                  title: "Feed X — material offset",
                  unit: "mm",
                  value: Number(state.offsetMm.toFixed(3)),
                  apply: (v) => machine.setOffset(Math.max(0, v)),
                }),
      });
      rows.push(rpmRow);
    } else {
      rows.push(rpmRow);
      rows.push({
        label: "Infeed / rev",
        unit: "1/100 mm",
        value: fmt(grind.infeedPerRevHundredthMm, 0),
        ...jog("infeed", valueRate("infeed")),
        jogDisabled: false,
        onEdit: () =>
          setEdit({
            title: "Infeed / rev",
            unit: "1/100 mm",
            value: grind.infeedPerRevHundredthMm,
            apply: (v) =>
              onGrindChange({
                ...grind,
                infeedPerRevHundredthMm: Math.max(MIN_INFEED, Math.round(v)),
              }),
          }),
      });
    }
  }

  // The pendant switches (axis selector, resolution) sit on the title line of
  // the first row.
  const switches = (
    <div className="flex gap-2">
      <SwitchChip
        label="Axis"
        value={mpgAxis ?? "OFF"}
        active={mpgAxis != null}
        editable={switchesEditable}
        onClick={cycleAxis}
      />
      <SwitchChip
        label="Step"
        value={`×${mult}`}
        active={mpgAxis != null}
        editable={switchesEditable}
        onClick={cycleMult}
      />
    </div>
  );

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border bg-surface px-4 py-3">
      {rows.map((r, i) => (
        <ReadoutRow
          key={r.label}
          {...r}
          aside={i === 0 ? switches : undefined}
          onStep={(amount) => apply(r.target, amount, "jog")}
        />
      ))}

      {edit && (
        <Numpad
          title={edit.title}
          unit={edit.unit}
          initialValue={edit.value}
          allowNegative={edit.allowNegative}
          onCancel={() => setEdit(null)}
          onConfirm={(v) => {
            edit.apply(v);
            setEdit(null);
          }}
        />
      )}
    </div>
  );
}

interface RowData {
  /** What the −/+ buttons drive. */
  target: JogTarget;
  label: string;
  /** Small note shown after the label (e.g. the current maximum). */
  hint?: string;
  unit: string;
  value: string;
  /** One jog step in the row's units (from the selected resolution). */
  step: number;
  /** Hold-repeat speed cap, units per second. */
  maxRate: number;
  jogDisabled: boolean;
  /** When set, tapping the display opens the numpad. */
  onEdit?: () => void;
  /** The handwheel currently drives this row. */
  mpgActive?: boolean;
}

type RowProps = Omit<RowData, "target"> & {
  onStep: (amount: number) => void;
  /** Extra content at the right end of the title line. */
  aside?: ReactNode;
};

function ReadoutRow({
  label,
  hint,
  unit,
  value,
  step,
  maxRate,
  onStep,
  jogDisabled,
  onEdit,
  mpgActive,
  aside,
}: RowProps) {
  const jogSize = "h-[3.25rem] w-16 text-3xl rounded-xl";
  const display = (
    <>
      {/* Handwheel marker: sits on the tile's top edge like a legend. */}
      {mpgActive && (
        <span
          title="Driven by the handwheel"
          className="absolute -top-2.5 left-3 rounded-md bg-accent px-1.5 py-0.5 text-[0.55rem] leading-none font-bold tracking-wider text-bg"
        >
          MPG
        </span>
      )}
      <SevenSegment value={value} className="h-9" />
      <span className="font-mono text-sm text-muted">{unit}</span>
    </>
  );

  return (
    <div className="flex flex-col gap-1">
      {/* No right padding: the switch chips end flush with the + button. */}
      <div
        className={`flex min-h-7 items-center gap-2 pl-1 ${aside ? "mb-1.5" : ""}`}
      >
        <span className="text-sm leading-none font-semibold uppercase tracking-wide text-muted">
          {label}
        </span>
        {hint && <span className="truncate text-xs text-muted/80">{hint}</span>}
        {aside && <div className="ml-auto shrink-0">{aside}</div>}
      </div>
      <div className="flex items-center gap-3">
        <JogButton
          dir={-1}
          step={step}
          maxRate={maxRate}
          onStep={onStep}
          disabled={jogDisabled}
          sizeClass={jogSize}
        >
          −
        </JogButton>
        {onEdit ? (
          <button
            type="button"
            onClick={onEdit}
            className={`relative flex flex-1 items-center justify-center gap-3 self-stretch rounded-xl bg-bg px-3 transition-colors active:bg-surface-2 ${mpgActive ? "ring-2 ring-accent" : ""}`}
          >
            {display}
          </button>
        ) : (
          <div
            className={`relative flex flex-1 items-center justify-center gap-3 self-stretch rounded-xl bg-bg px-3 ${mpgActive ? "ring-2 ring-accent" : ""}`}
          >
            {display}
          </div>
        )}
        <JogButton
          dir={1}
          step={step}
          maxRate={maxRate}
          onStep={onStep}
          disabled={jogDisabled}
          sizeClass={jogSize}
        >
          +
        </JogButton>
      </div>
    </div>
  );
}

/**
 * One pendant switch as a compact chip on the readout's title line: caption +
 * selected value. Read-only with pendant hardware; tap to cycle without it.
 */
function SwitchChip({
  label,
  value,
  active,
  editable,
  onClick,
}: {
  label: string;
  value: string;
  active: boolean;
  editable: boolean;
  onClick: () => void;
}) {
  const content = (
    <>
      <span className="text-[0.5rem] font-semibold uppercase tracking-wider opacity-70">
        {label}
      </span>
      <span className="font-mono text-sm font-bold">{value}</span>
    </>
  );
  const cls = `flex h-7 min-w-[4.5rem] items-center justify-center gap-1.5 rounded-lg px-2 ${
    active ? "bg-accent/15 text-accent" : "bg-bg text-muted"
  }`;
  return editable ? (
    <button
      type="button"
      title="No pendant — tap to change"
      onClick={onClick}
      className={`${cls} transition-colors active:bg-surface-2`}
    >
      {content}
    </button>
  ) : (
    <div title="Set on the pendant" className={cls}>
      {content}
    </div>
  );
}

/** Fixed-width value: integer part padded to 3 cells, then `decimals` places. */
function fmt(value: number, decimals: number): string {
  const s = Math.abs(value).toFixed(decimals);
  if (decimals === 0) return s.padStart(3, " ");
  const [int, dec] = s.split(".");
  return `${int.padStart(3, " ")}.${dec}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

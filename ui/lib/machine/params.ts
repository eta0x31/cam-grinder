import type { MachineConfig } from "@/lib/types";
import { stepRateCap } from "./motion";

/**
 * Machine parameter registry
 * --------------------------
 * The single list of every machine parameter: where it lives in
 * {@link MachineConfig}, its config.yaml key, unit, range and default. The
 * config file reader / writer, the server-side validation and the settings
 * tables (Settings > Machine) are all generated from it, so adding a parameter
 * means adding one entry here (plus using it where it takes effect).
 */

export type ParamKind = "number" | "integer" | "bool";

/** Which running process must be restarted for a change to take effect. */
export type RestartTarget = "motiond" | "pendant";

export interface ParamDef {
  /**
   * config.yaml key (globally unique). Virtual parameters (derived from
   * others, editable for convenience) have none and are not stored.
   */
  key?: string;
  /** Dotted path in MachineConfig, e.g. "axes.x.maxSpeed". */
  path?: string;
  label: string;
  hint?: string;
  unit?: string;
  kind: ParamKind;
  /** Inclusive lower bound (unless {@link minExclusive}). */
  min?: number;
  minExclusive?: boolean;
  /** Inclusive upper bound. */
  max?: number;
  /** Factory default (bool: 0 / 1). */
  default?: number;
  /** Labels shown for false / true of a bool. */
  boolLabels?: [string, string];
  /** Derived information shown next to the value (read-only). */
  note?: (c: MachineConfig) => string | null;
  /** Getter / setter for virtual parameters. */
  get?: (c: MachineConfig) => number;
  set?: (c: MachineConfig, v: number) => MachineConfig;
  /** A change only takes effect after restarting this helper process. */
  restart?: RestartTarget;
}

export interface ParamSection {
  id: string;
  title: string;
  description?: string;
  params: ParamDef[];
}

const fmt = (v: number) => formatValue(v);
const rpm = (degPerSec: number) => degPerSec / 6;

function profileParams(
  key: "program" | "jog" | "handwheel" | "rotation",
  label: string,
): ParamDef[] {
  const both = key !== "rotation";
  return [
    {
      key: `${key}-speedPct`,
      path: `profiles.${key}.speedPct`,
      label: `${label} — speed`,
      unit: "%",
      kind: "integer",
      min: 1,
      max: 100,
      default: { program: 70, jog: 25, handwheel: 20, rotation: 25 }[key],
      note: (c) => {
        const p = c.profiles[key].speedPct / 100;
        const a = effSpeed(c, "a") * p;
        return both
          ? `X ${fmt(effSpeed(c, "x") * p)} mm/s · A ${fmt(a)} °/s`
          : `A ${fmt(rpm(a))} rpm`;
      },
    },
    {
      key: `${key}-accelPct`,
      path: `profiles.${key}.accelPct`,
      label: `${label} — acceleration`,
      unit: "%",
      kind: "integer",
      min: 1,
      max: 100,
      default: { program: 100, jog: 50, handwheel: 100, rotation: 25 }[key],
      note: (c) => {
        const p = c.profiles[key].accelPct / 100;
        const a = `A ${fmt(c.axes.a.maxAccel * p)} °/s²`;
        return both ? `X ${fmt(c.axes.x.maxAccel * p)} mm/s² · ${a}` : a;
      },
    },
  ];
}

export const PARAM_SECTIONS: ParamSection[] = [
  {
    id: "geometry",
    title: "Machine geometry (X axis)",
    description:
      "X = wheel-center distance from the cam rotation axis (real zero = wheel axis over cam axis).",
    params: [
      {
        key: "X-endStop",
        path: "xEndStopMm",
        label: "Home position (end stop)",
        hint: "Where homing ends; upper X soft limit and park position",
        unit: "mm",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 200,
      },
      {
        key: "dressingDiamondOffset",
        path: "dressingDiamondOffsetMm",
        label: "Dressing diamond — from cam axis",
        hint: "Wheel radius = X at diamond contact − this",
        unit: "mm",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 50,
      },
      {
        label: "Home position → dressing diamond",
        hint: "Derived; editing it moves the home position",
        unit: "mm",
        kind: "number",
        min: 0,
        minExclusive: true,
        get: (c) => c.xEndStopMm - c.dressingDiamondOffsetMm,
        set: (c, v) => ({ ...c, xEndStopMm: round6(c.dressingDiamondOffsetMm + v) }),
      },
      {
        key: "X-minPosition",
        path: "xMinMm",
        label: "X minimum (soft limit)",
        hint: "The wheel center never moves closer to the cam axis",
        unit: "mm",
        kind: "number",
        min: 0,
        default: 0,
      },
    ],
  },
  {
    id: "drives",
    title: "Axis drives",
    description: "Step/dir output to the drives. Changes restart the step daemon (X must be homed again).",
    params: [
      {
        key: "X-axisSteps",
        path: "xAxisSteps",
        label: "X resolution",
        unit: "steps/mm",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 800,
        note: (c) => `${fmt(1000 / c.xAxisSteps)} µm/step`,
      },
      {
        key: "A-axisSteps",
        path: "aAxisSteps",
        label: "A resolution",
        unit: "steps/rev",
        kind: "integer",
        min: 1,
        default: 1200,
        note: (c) => `${fmt(360 / c.aAxisSteps)} °/step`,
      },
      {
        key: "xInvertDir",
        path: "output.xInvertDir",
        label: "X direction",
        kind: "bool",
        default: 0,
        boolLabels: ["Normal", "Inverted"],
        restart: "motiond",
      },
      {
        key: "aInvertDir",
        path: "output.aInvertDir",
        label: "A direction",
        kind: "bool",
        default: 0,
        boolLabels: ["Normal", "Inverted"],
        restart: "motiond",
      },
      {
        key: "enableActiveLow",
        path: "output.enableActiveLow",
        label: "Driver enable signal",
        kind: "bool",
        default: 0,
        boolLabels: ["High = on", "Low = on"],
        restart: "motiond",
      },
      {
        key: "bufferMs",
        path: "output.bufferMs",
        label: "Setpoint buffer",
        hint: "Smoothing vs. latency of the step stream",
        unit: "ms",
        kind: "integer",
        min: 20,
        max: 1000,
        default: 100,
        restart: "motiond",
      },
    ],
  },
  {
    id: "homing",
    title: "Homing",
    params: [
      {
        key: "xHomingSec",
        path: "output.xHomingSec",
        label: "X homing time",
        hint: "X drive homes itself on enable; wait this long before stepping",
        unit: "s",
        kind: "number",
        min: 0,
        max: 600,
        default: 15,
      },
      {
        key: "returnHomeSpeed",
        path: "grind.returnHomeMmps",
        label: "Return-to-home speed",
        hint: "Linear move back to the park position after a grind",
        unit: "mm/s",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 40,
        note: (c) =>
          c.grind.returnHomeMmps > programX(c)
            ? `capped at ${fmt(programX(c))} mm/s (program)`
            : null,
      },
      {
        key: "parkClearance",
        path: "grind.parkClearanceMm",
        label: "Park clearance",
        hint: "After a grind X parks this far before the end stop (never back onto the homing stop)",
        unit: "mm",
        kind: "number",
        min: 0,
        max: 50,
        default: 2,
        note: (c) => `parks at X ${fmt(c.xEndStopMm - c.grind.parkClearanceMm)} mm`,
      },
    ],
  },
  {
    id: "limits",
    title: "Axis limits",
    description: "Hard maximum per axis. Every motion profile is a percentage of these.",
    params: [
      {
        key: "X-maxSpeed",
        path: "axes.x.maxSpeed",
        label: "X max speed",
        unit: "mm/s",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 150,
        note: (c) => stepCapNote(c, "x", "mm/s"),
      },
      {
        key: "X-maxAccel",
        path: "axes.x.maxAccel",
        label: "X max acceleration",
        unit: "mm/s²",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 500,
      },
      {
        key: "A-maxSpeed",
        path: "axes.a.maxSpeed",
        label: "A max speed",
        unit: "°/s",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 720,
        note: (c) =>
          stepCapNote(c, "a", "°/s") ?? `${fmt(rpm(c.axes.a.maxSpeed))} rpm`,
      },
      {
        key: "A-maxAccel",
        path: "axes.a.maxAccel",
        label: "A max acceleration",
        unit: "°/s²",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 1800,
      },
    ],
  },
  {
    id: "profiles",
    title: "Motion profiles",
    description: "Percent of the axis limits; the resulting values are shown on the right.",
    params: [
      ...profileParams("program", "Program moves"),
      ...profileParams("jog", "Jog buttons"),
      ...profileParams("handwheel", "Handwheel"),
      ...profileParams("rotation", "Grind rotation"),
    ],
  },
  {
    id: "grind",
    title: "Grind process",
    params: [
      {
        key: "finishAllowance",
        path: "grind.finishAllowanceMm",
        label: "Finishing allowance",
        hint: "Uniform stock left by roughing, removed by the finishing passes",
        unit: "mm",
        kind: "number",
        min: 0,
        max: 20,
        default: 1,
      },
      {
        key: "approachSpeed",
        path: "grind.approachMmps",
        label: "Approach speed",
        hint: "Wheel travel to the synchronized position at rotation start",
        unit: "mm/s",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 20,
      },
      {
        key: "approachSafeDistance",
        path: "grind.approachSafeDistanceMm",
        label: "Approach safety distance",
        hint: "The approach stops this far before the blank (nose + finishing allowance) — touch off by hand with Feed X",
        unit: "mm",
        kind: "number",
        min: 0,
        max: 100,
        default: 10,
      },
      {
        key: "feedJogMaxSpeed",
        path: "grind.feedJogMaxMmps",
        label: "Manual Feed X max speed",
        hint: "Press-and-hold during the approach (also capped by the jog profile)",
        unit: "mm/s",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 12,
      },
      {
        key: "retractLift",
        path: "grind.retractLiftMm",
        label: "Retract lift-off",
        hint: "Stop: wheel lifts this far, synchronized, before the cam brakes",
        unit: "mm",
        kind: "number",
        min: 0,
        minExclusive: true,
        max: 50,
        default: 2,
      },
      {
        key: "retractLiftTime",
        path: "grind.retractLiftSec",
        label: "Retract lift-off time",
        hint: "Stop: the cam keeps turning synchronized this long while the wheel lifts off gently (S-curve); then the cam brakes as hard as the axes allow",
        unit: "s",
        kind: "number",
        min: 0.2,
        max: 10,
        default: 1,
      },
    ],
  },
  {
    id: "defaults",
    title: "Start-up defaults",
    description: "Preset when the application starts; adjustable while grinding.",
    params: [
      {
        key: "defaultRpm",
        path: "grind.defaultRpm",
        label: "Rotation speed",
        unit: "rpm",
        kind: "number",
        min: 0,
        minExclusive: true,
        default: 6,
      },
      {
        key: "defaultInfeed",
        path: "grind.defaultInfeedHundredthMm",
        label: "Infeed per revolution",
        unit: "1/100 mm",
        kind: "integer",
        min: 1,
        max: 1000,
        default: 5,
      },
    ],
  },
  {
    id: "pendant",
    title: "Pendant & worklight",
    params: [
      {
        key: "enableLockoutMs",
        path: "pendant.enableLockoutMs",
        label: "Enable button lock-out",
        hint: "A second press within this time is ignored (contact bounce)",
        unit: "ms",
        kind: "integer",
        min: 0,
        max: 5000,
        default: 300,
      },
      {
        key: "axisDebounceMs",
        path: "pendant.axisDebounceMs",
        label: "Axis selector debounce",
        hint: "A new selector position must be stable this long",
        unit: "ms",
        kind: "integer",
        min: 0,
        max: 2000,
        default: 200,
        restart: "pendant",
      },
      {
        key: "blinkOnLimit",
        path: "pendant.blinkOnLimit",
        label: "Blink worklight at soft limits",
        kind: "bool",
        default: 1,
        boolLabels: ["Off", "On"],
      },
      {
        key: "blinkHalfPeriodMs",
        path: "pendant.blinkHalfPeriodMs",
        label: "Blink half period",
        unit: "ms",
        kind: "integer",
        min: 50,
        max: 5000,
        default: 300,
        restart: "pendant",
      },
      {
        key: "limitBlinkHoldMs",
        path: "pendant.limitBlinkHoldMs",
        label: "Blink hold after limit",
        unit: "ms",
        kind: "integer",
        min: 0,
        max: 10000,
        default: 1500,
      },
    ],
  },
];

/** Every stored parameter (with a config.yaml key). */
export const STORED_PARAMS: (ParamDef & { key: string; path: string })[] =
  PARAM_SECTIONS.flatMap((s) => s.params).filter(
    (p): p is ParamDef & { key: string; path: string } => !!p.key && !!p.path,
  );

/** Max speed an axis really reaches: config value capped by the step rate. */
function effSpeed(c: MachineConfig, axis: "x" | "a"): number {
  return Math.min(c.axes[axis].maxSpeed, stepRateCap(c, axis));
}

function stepCapNote(c: MachineConfig, axis: "x" | "a", unit: string): string | null {
  const cap = stepRateCap(c, axis);
  return c.axes[axis].maxSpeed > cap
    ? `capped at ${fmt(cap)} ${unit} (max step rate 190 kHz)`
    : null;
}

function programX(c: MachineConfig): number {
  return (effSpeed(c, "x") * c.profiles.program.speedPct) / 100;
}

function round6(v: number): number {
  return Number(v.toFixed(6));
}

// --- Access ------------------------------------------------------------------

export function getParam(c: MachineConfig, p: ParamDef): number {
  if (p.get) return p.get(c);
  let v: unknown = c;
  for (const k of p.path!.split(".")) v = (v as Record<string, unknown>)?.[k];
  if (typeof v === "boolean") return v ? 1 : 0;
  return typeof v === "number" ? v : NaN;
}

export function setParam(c: MachineConfig, p: ParamDef, value: number): MachineConfig {
  if (p.set) return p.set(c, value);
  const v: number | boolean = p.kind === "bool" ? value !== 0 : value;
  return setPath(c, p.path!.split("."), v) as MachineConfig;
}

function setPath(obj: unknown, keys: string[], v: unknown): unknown {
  const [k, ...rest] = keys;
  const o = (obj ?? {}) as Record<string, unknown>;
  return { ...o, [k]: rest.length ? setPath(o[k], rest, v) : v };
}

/** A config with every stored parameter at its factory default. */
export function defaultConfig(): MachineConfig {
  let c = {} as MachineConfig;
  for (const p of STORED_PARAMS) c = setParam(c, p, p.default ?? 0);
  return c;
}

/**
 * Build a full config from loose values (key → number). Missing values take
 * their default — a config.yaml from an older software version keeps working
 * after an update and simply gains the new parameters.
 */
export function configFromValues(values: Record<string, number | undefined>): MachineConfig {
  let c = {} as MachineConfig;
  for (const p of STORED_PARAMS) {
    const v = values[p.key];
    c = setParam(c, p, v ?? p.default ?? 0);
  }
  return c;
}

/** Error message for one value, or null when valid. */
export function checkParam(p: ParamDef, v: number): string | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return `${p.label}: not a number`;
  if (p.kind === "bool") return v === 0 || v === 1 ? null : `${p.label}: must be 0 or 1`;
  if (p.kind === "integer" && !Number.isInteger(v)) return `${p.label}: must be a whole number`;
  const u = p.unit ? ` ${p.unit}` : "";
  if (p.min != null && (p.minExclusive ? v <= p.min : v < p.min)) {
    return `${p.label}: must be ${p.minExclusive ? "greater than" : "at least"} ${p.min}${u}`;
  }
  if (p.max != null && v > p.max) return `${p.label}: must be at most ${p.max}${u}`;
  return null;
}

/** All problems of a config (single values + cross checks); empty = valid. */
export function validateParams(c: MachineConfig): string[] {
  const errors: string[] = [];
  for (const p of STORED_PARAMS) {
    const e = checkParam(p, getParam(c, p));
    if (e) errors.push(e);
  }
  if (errors.length) return errors;
  if (c.dressingDiamondOffsetMm >= c.xEndStopMm) {
    errors.push("The dressing diamond must lie between the cam axis and the home position");
  }
  if (c.xMinMm >= c.dressingDiamondOffsetMm) {
    errors.push("X minimum must be smaller than the dressing diamond distance");
  }
  return errors;
}

/** Stored parameters whose values differ between two configs. */
export function diffParams(a: MachineConfig, b: MachineConfig) {
  return STORED_PARAMS.filter((p) => getParam(a, p) !== getParam(b, p)).map((p) => ({
    param: p as ParamDef,
    from: getParam(a, p),
    to: getParam(b, p),
  }));
}

/** Display text of a value (bools by label). */
export function displayValue(p: ParamDef, v: number): string {
  if (p.kind === "bool") return (p.boolLabels ?? ["No", "Yes"])[v ? 1 : 0];
  return formatValue(v);
}

/** Compact number: at most 4 significant decimals, no trailing zeros. */
export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const decimals = abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 10 ? 2 : abs >= 1 ? 3 : 4;
  return v
    .toFixed(decimals)
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}

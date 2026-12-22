import { wheelContact } from "@/lib/toolpath/envelope";
import type {
  AxisLimits,
  MachineConfig,
  MotionProfile,
  MotionProfiles,
} from "@/lib/types";

/**
 * Motion limits concept
 * ---------------------
 * Each axis has ONE hard limit pair (max speed, max acceleration) — what the
 * drive and the mechanics can safely do. Every kind of motion (program moves,
 * jog buttons, handwheel, grind rotation) is then just a percentage of those
 * limits. Raising/lowering an axis limit therefore scales every motion of that
 * axis consistently, and no derived speed can ever exceed the hardware limit.
 */

/** Factory defaults, used when config.yaml lacks a value. */
export const DEFAULT_AXES: MachineConfig["axes"] = {
  x: { maxSpeed: 150, maxAccel: 500 },
  a: { maxSpeed: 720, maxAccel: 1800 },
};

export const DEFAULT_PROFILES: MotionProfiles = {
  program: { speedPct: 70, accelPct: 100 },
  jog: { speedPct: 25, accelPct: 50 },
  handwheel: { speedPct: 20, accelPct: 100 },
  rotation: { speedPct: 25, accelPct: 25 },
};

/** Display metadata for the profiles (settings UI). */
export const PROFILE_INFO: Record<
  keyof MotionProfiles,
  { label: string; hint: string; axes: ("x" | "a")[] }
> = {
  program: {
    label: "Program moves",
    hint: "Homing, go-to position, approach to the cam, retract & park, turn back to A 0",
    axes: ["x", "a"],
  },
  jog: {
    label: "Jog buttons",
    hint: "−/+ buttons incl. Feed X: tap steps and press-and-hold (ramps up to this speed)",
    axes: ["x", "a"],
  },
  handwheel: {
    label: "Handwheel",
    hint: "MPG pendant incl. Feed X — turning faster than this is smoothed out",
    axes: ["x", "a"],
  },
  rotation: {
    label: "Grind rotation",
    hint: "Max cam rotation speed and spin-up / stop ramp while grinding",
    axes: ["a"],
  },
};

/** Effective limits of one axis for one motion profile. */
export interface Kinematics {
  /** mm/s (X) or deg/s (A). */
  speed: number;
  /** mm/s² (X) or deg/s² (A). */
  accel: number;
}

export function derive(axis: AxisLimits, profile: MotionProfile): Kinematics {
  return {
    speed: (axis.maxSpeed * clampPct(profile.speedPct)) / 100,
    accel: (axis.maxAccel * clampPct(profile.accelPct)) / 100,
  };
}

/** All derived limits for both axes, ready for the motion loop. */
export interface DerivedLimits {
  x: Record<"program" | "jog" | "handwheel", Kinematics>;
  a: Record<keyof MotionProfiles, Kinematics>;
  /** Max grind rotation speed in rpm (from the A rotation profile). */
  maxRpm: number;
  /**
   * Hard X-axis limits (mm/s, mm/s²) — what synchronized motion may demand.
   * maxSpeed already includes the step-rate cap.
   */
  xAxis: AxisLimits;
  /** X max speed is set by the step rate (resolution), not by the config value. */
  xSpeedByStepRate: boolean;
  /** Max speed (mm/s) of the manual Feed X jog during the approach. */
  feedJogMax: number;
}

/**
 * Highest step rate the step daemon outputs (steps/s): 95 % of
 * 1 / (2 x 2.5 µs pulse width) — must match `max_step_hz` in motiond.c.
 */
export const MAX_STEP_HZ = 190_000;

/**
 * Speed (units/s) an axis can really reach: its configured max speed, capped
 * by the max step rate (X: mm/s from steps/mm, A: deg/s from steps/rev).
 */
export function stepRateCap(config: MachineConfig, axis: "x" | "a"): number {
  const perUnit = axis === "x" ? config.xAxisSteps : config.aAxisSteps / 360;
  return perUnit > 0 ? MAX_STEP_HZ / perUnit : Infinity;
}

/** Profile limits, with the speed capped AFTER the percentage is applied. */
function deriveCapped(axis: AxisLimits, profile: MotionProfile, cap: number): Kinematics {
  const k = derive(axis, profile);
  return { speed: Math.min(k.speed, cap), accel: k.accel };
}

export function deriveLimits(config: MachineConfig | null): DerivedLimits {
  const axes = config?.axes ?? DEFAULT_AXES;
  // The daemon cannot step faster than MAX_STEP_HZ. The cap is applied to each
  // derived speed (not to the axis limit before the percentage): a profile at
  // 25 % of the configured speed must not shrink just because the full axis
  // speed is out of reach at a fine resolution.
  const capX = config ? stepRateCap(config, "x") : Infinity;
  const capA = config ? stepRateCap(config, "a") : Infinity;
  const p = config?.profiles ?? DEFAULT_PROFILES;
  const rotation = deriveCapped(axes.a, p.rotation, capA);
  const xMaxSpeed = Math.min(axes.x.maxSpeed, capX);
  return {
    x: {
      program: deriveCapped(axes.x, p.program, capX),
      jog: deriveCapped(axes.x, p.jog, capX),
      handwheel: deriveCapped(axes.x, p.handwheel, capX),
    },
    a: {
      program: deriveCapped(axes.a, p.program, capA),
      jog: deriveCapped(axes.a, p.jog, capA),
      handwheel: deriveCapped(axes.a, p.handwheel, capA),
      rotation,
    },
    maxRpm: rotation.speed / 6, // deg/s -> rev/min
    xAxis: { ...axes.x, maxSpeed: xMaxSpeed },
    xSpeedByStepRate: capX < axes.x.maxSpeed,
    feedJogMax: Math.min(config?.grind.feedJogMaxMmps ?? 12, xMaxSpeed),
  };
}

// --- Synchronized motion: X demand of a cam profile ------------------------

/**
 * How hard a cam profile drives the X axis, per unit of A motion. While the cam
 * rotates synchronously, the wheel-center position is X = d(φ), so
 *
 *   vX = d'(φ)·ω            aX = d''(φ)·ω² + d'(φ)·α
 *
 * (ω = A speed in rad/s, α = A acceleration in rad/s²).
 */
export interface SyncDemand {
  /** max |dX/dφ| over one revolution, mm/rad. */
  maxSlope: number;
  /** max |d²X/dφ²| over one revolution, mm/rad². */
  maxCurvature: number;
}

/** Angular sample count for the demand analysis (0.5° steps). */
const DEMAND_SAMPLES = 720;
/**
 * Half-width (samples) of the circular moving average applied to d(φ) before
 * differentiating — removes the bin quantization of the envelope (which would
 * otherwise read as huge, fake curvature) while keeping real profile features.
 */
const DEMAND_SMOOTH = 2;

/** Analyze the envelope d(φ) of a profile for a given wheel radius. */
export function syncDemand(radii: Float64Array, wheelRadius: number): SyncDemand {
  const n = DEMAND_SAMPLES;
  const bins = radii.length;
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    raw[i] = wheelContact(radii, bins, (i / n) * 2 * Math.PI, 0, wheelRadius).d;
  }
  const d = new Float64Array(n);
  const w = 2 * DEMAND_SMOOTH + 1;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -DEMAND_SMOOTH; k <= DEMAND_SMOOTH; k++) {
      sum += raw[(i + k + n) % n];
    }
    d[i] = sum / w;
  }
  const h = (2 * Math.PI) / n;
  let maxSlope = 0;
  let maxCurvature = 0;
  for (let i = 0; i < n; i++) {
    const prev = d[(i - 1 + n) % n];
    const next = d[(i + 1) % n];
    const slope = Math.abs(next - prev) / (2 * h);
    const curv = Math.abs(next - 2 * d[i] + prev) / (h * h);
    if (slope > maxSlope) maxSlope = slope;
    if (curv > maxCurvature) maxCurvature = curv;
  }
  return { maxSlope, maxCurvature };
}

/** Which X limit sets the synchronized rotation-speed cap. */
export type SyncLimit = "speed" | "accel";

/**
 * Highest synchronized rotation speed (rpm) at which the profile keeps the X
 * axis within its hard limits — speed AND acceleration, including the extra X
 * acceleration while the rotation ramps up/down at `aAccelDeg` (deg/s²) — and
 * which of the two is the binding one.
 */
export function syncMaxRpm(
  demand: SyncDemand,
  xAxis: AxisLimits,
  aAccelDeg: number,
): { rpm: number; limit: SyncLimit } {
  const alpha = aAccelDeg * (Math.PI / 180);
  let omegaSpeed = Infinity;
  if (demand.maxSlope > 1e-9) {
    omegaSpeed = xAxis.maxSpeed / demand.maxSlope;
  }
  // d''·ω² + d'·α ≤ aMax  (both maxima added — conservative)
  let omegaAccel = Infinity;
  const accelBudget = xAxis.maxAccel - demand.maxSlope * alpha;
  if (demand.maxCurvature > 1e-9) {
    omegaAccel = accelBudget > 0 ? Math.sqrt(accelBudget / demand.maxCurvature) : 0;
  }
  const limit: SyncLimit = omegaAccel < omegaSpeed ? "accel" : "speed";
  const omega = Math.min(omegaSpeed, omegaAccel);
  return { rpm: (omega * 60) / (2 * Math.PI), limit }; // rad/s -> rpm
}

function clampPct(pct: number): number {
  return pct < 1 ? 1 : pct > 100 ? 100 : pct;
}

// --- Kinematics helpers used by the (mock) motion loop ---------------------

/** Move velocity `v` toward `vDes` by at most `dv`. */
export function approachVelocity(v: number, vDes: number, dv: number): number {
  if (vDes > v) return Math.min(vDes, v + dv);
  return Math.max(vDes, v - dv);
}

/**
 * One time step of a trapezoidal point-to-point move: accelerate up to `vMax`,
 * cruise, and decelerate so the axis stops exactly at `target`.
 */
export function stepToward(
  pos: number,
  v: number,
  target: number,
  vMax: number,
  accel: number,
  dt: number,
): { pos: number; v: number; done: boolean } {
  const a = Math.max(accel, 1e-6);
  const dist = target - pos;
  if (Math.abs(dist) < 1e-9 && Math.abs(v) <= a * dt) {
    return { pos: target, v: 0, done: true };
  }
  const dir = Math.sign(dist);
  // Highest speed from which the axis can still stop at the target, for the
  // DISCRETE loop: the new speed is applied for a whole frame before the next
  // check, and each frame can shed only a·dt. The continuous √(2·a·d) ignores
  // that one-frame lag, so the axis arrives too fast and snaps to a dead stop
  // (no decel ramp — e.g. jogging into a soft limit). Solving
  //   d = a·dt²·n(n+1)/2,  v = n·a·dt   for v gives:
  const adt = a * dt;
  const vStop = Math.sqrt((adt * adt) / 4 + 2 * a * Math.abs(dist)) - adt / 2;
  const nv = approachVelocity(v, dir * Math.min(vMax, vStop), a * dt);
  const np = pos + nv * dt;
  // Crossing the target this step: snap onto it (the remaining error is
  // smaller than one step of the decel ramp).
  if ((target - np) * dir <= 0) return { pos: target, v: 0, done: true };
  return { pos: np, v: nv, done: false };
}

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
  /** Per sample (φ_i = i·2π/n): signed dX/dφ, mm/rad. */
  slope: Float64Array;
  /** Per sample: signed d²X/dφ², mm/rad². */
  curvature: Float64Array;
  /**
   * Per sample: how far the wheel's contact point travels ALONG the finished
   * profile per radian of cam rotation, ds/dφ (mm/rad), smoothed. Times the A
   * speed (rad/s) this is the surface (cutting) speed of the cam at the wheel.
   */
  surfaceRate: Float64Array;
}

/** Angular sample count for the demand analysis (0.5° steps). */
const DEMAND_SAMPLES = 720;
/**
 * Half-width (samples) of the circular moving average applied to d(φ) before
 * differentiating — removes the bin quantization of the envelope (which would
 * otherwise read as huge, fake curvature) while keeping real profile features.
 */
const DEMAND_SMOOTH = 2;
/**
 * Half-width (samples, ±3°) of the window over which the contact point's
 * travel along the profile is differentiated. The contact is quantized to
 * profile bins (0.05°), so a narrow window reads as noise; it also spreads the
 * jump where the wheel bridges a concave spot over a few degrees.
 */
const SURFACE_WINDOW = 6;
/** Half-width (samples, ±2°) of the moving average applied to the rate. */
const SURFACE_SMOOTH = 4;

/** Analyze the envelope d(φ) of a profile for a given wheel radius. */
export function syncDemand(radii: Float64Array, wheelRadius: number): SyncDemand {
  const n = DEMAND_SAMPLES;
  const bins = radii.length;
  const raw = new Float64Array(n);
  const contactBin = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = wheelContact(radii, bins, (i / n) * 2 * Math.PI, 0, wheelRadius);
    raw[i] = c.d;
    contactBin[i] = c.bin + c.frac; // fractional bin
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
  const slope = new Float64Array(n);
  const curvature = new Float64Array(n);
  let maxSlope = 0;
  let maxCurvature = 0;
  for (let i = 0; i < n; i++) {
    const prev = d[(i - 1 + n) % n];
    const next = d[(i + 1) % n];
    slope[i] = (next - prev) / (2 * h);
    curvature[i] = (next - 2 * d[i] + prev) / (h * h);
    if (Math.abs(slope[i]) > maxSlope) maxSlope = Math.abs(slope[i]);
    if (Math.abs(curvature[i]) > maxCurvature) maxCurvature = Math.abs(curvature[i]);
  }
  return {
    maxSlope,
    maxCurvature,
    slope,
    curvature,
    surfaceRate: contactTravelRate(radii, contactBin, h),
  };
}

/**
 * ds/dφ of the contact point along the profile outline (see
 * {@link SyncDemand.surfaceRate}), from the contact bin at each sample.
 */
function contactTravelRate(
  radii: Float64Array,
  contactBin: Float64Array,
  h: number,
): Float64Array {
  const bins = radii.length;
  const n = contactBin.length;
  // Arc length along the outline from bin 0 to each bin.
  const arc = new Float64Array(bins + 1);
  let px = radii[0];
  let py = 0;
  for (let j = 1; j <= bins; j++) {
    const a = ((j % bins) / bins) * 2 * Math.PI;
    const r = radii[j % bins];
    const x = r * Math.cos(a);
    const y = r * Math.sin(a);
    arc[j] = arc[j - 1] + Math.hypot(x - px, y - py);
    px = x;
    py = y;
  }
  const perimeter = arc[bins];
  // Arc length at a fractional bin position.
  const arcAt = (b: number): number => {
    const w = ((b % bins) + bins) % bins;
    const j = Math.floor(w);
    return arc[j] + (arc[j + 1] - arc[j]) * (w - j);
  };
  // Unwrapped position of the contact along the outline: each step takes the
  // shorter way round (the contact moves well under half the outline per 0.5°).
  const s = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) {
    let ds = arcAt(contactBin[i % n]) - arcAt(contactBin[i - 1]);
    if (ds > perimeter / 2) ds -= perimeter;
    else if (ds < -perimeter / 2) ds += perimeter;
    s[i] = s[i - 1] + ds;
  }
  const lap = s[n]; // ± one perimeter per revolution
  const sAt = (i: number): number => {
    const k = Math.floor(i / n);
    return s[i - k * n] + k * lap;
  };
  const raw = new Float64Array(n);
  const W = SURFACE_WINDOW;
  for (let i = 0; i < n; i++) {
    raw[i] = Math.abs(sAt(i + W) - sAt(i - W)) / (2 * W * h);
  }
  // On a nose the contact moves less than one bin per sample, and the
  // profile's own ripple shows up as ±20 % noise in the (tiny) rate — the
  // CCS plan would chase it and the cutting-speed readout would jitter.
  const rate = new Float64Array(n);
  const k = SURFACE_SMOOTH;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = -k; j <= k; j++) sum += raw[(i + j + n) % n];
    rate[i] = sum / (2 * k + 1);
  }
  return rate;
}

/** Linear interpolation of a per-sample table over one revolution at angle φ. */
export function sampleRevolution(table: Float64Array, phi: number): number {
  const n = table.length;
  const twoPi = 2 * Math.PI;
  const f = ((((phi % twoPi) + twoPi) % twoPi) / twoPi) * n;
  const i0 = Math.floor(f) % n;
  const t = f - Math.floor(f);
  return table[i0] * (1 - t) + table[(i0 + 1) % n] * t;
}

// --- Constant cutting speed (CCS) --------------------------------------------

/**
 * Planned CCS rotation speed over one revolution for a set cutting speed.
 *
 * The cutting speed is the A speed times how fast the wheel's contact point
 * travels along the profile, v = ω·ds/dφ — so holding v needs ω = v / (ds/dφ):
 * slow where the contact races (flanks), fast where it creeps (nose).
 */
export interface CcsPlan {
  /** The set cutting speed (mm/s) this plan was made for. */
  vSet: number;
  /** Per sample: planned A speed (rad/s). */
  omega: Float64Array;
  /** Average speed over a revolution, rev/s (ETA, readout). */
  avgRevPerSec: number;
  /** Share of the revolution (0..1) where the set cutting speed is held. */
  held: number;
}

/** A sample counts as "held" at ≥ this share of the set cutting speed. */
const CCS_HELD = 0.97;
/**
 * Share of the X hard limits the CCS plan may use. At high cutting speeds the
 * plan runs X AT its limit over long stretches (CR touches it only at the
 * steepest point), so the small errors of the real loop — the smoothed slope
 * (~2 % under the exact one), 60 Hz frames with jitter — would push it over.
 */
const CCS_X_MARGIN = 0.9;

/**
 * Plan the A speed for cutting speed `vSet` (mm/s):
 *  1. per-angle ceiling ω = vSet / (ds/dφ), capped by the grind-rotation max
 *     speed `omegaMax` (rad/s) and by the synchronized X axis' hard limits at
 *     that angle, with CCS_X_MARGIN headroom (|d'|·ω ≤ X speed,
 *     |d''|·ω² + |d'|·α ≤ X accel);
 *  2. forward + backward pass (ω² changes by at most 2·α per radian): the cam
 *     brakes early enough before every slow spot and speeds up again within
 *     the grind-rotation acceleration `alphaDeg` (deg/s²), in both directions.
 * Where step 1 or 2 lowers the speed the cutting speed falls below vSet — it
 * never rises above it.
 */
export function planCcs(
  demand: SyncDemand,
  vSet: number,
  omegaMax: number,
  xAxis: AxisLimits,
  alphaDeg: number,
): CcsPlan {
  const rate = demand.surfaceRate;
  const n = rate.length;
  const h = (2 * Math.PI) / n;
  const alpha = Math.max(alphaDeg * (Math.PI / 180), 1e-6);
  const xSpeed = xAxis.maxSpeed * CCS_X_MARGIN;
  const xAccel = xAxis.maxAccel * CCS_X_MARGIN;
  const om = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // Worst X demand of the sample and its neighbours (the loop interpolates).
    let slope = 0;
    let curv = 0;
    for (let k = -1; k <= 1; k++) {
      const j = (i + k + n) % n;
      slope = Math.max(slope, Math.abs(demand.slope[j]));
      curv = Math.max(curv, Math.abs(demand.curvature[j]));
    }
    let lim = Math.min(omegaMax, vSet / Math.max(rate[i], 1e-6));
    if (slope > 1e-9) lim = Math.min(lim, xSpeed / slope);
    if (curv > 1e-9) {
      const budget = xAccel - slope * alpha;
      lim = Math.min(lim, budget > 0 ? Math.sqrt(budget / curv) : 0);
    }
    om[i] = Math.max(lim, 1e-4); // never plan a stand-still
  }
  // Two laps each way settle the wrap-around of the circular profile.
  const dv2 = 2 * alpha * h;
  for (let lap = 0; lap < 2 * n; lap++) {
    const i = lap % n;
    const prev = om[(i - 1 + n) % n];
    om[i] = Math.min(om[i], Math.sqrt(prev * prev + dv2));
  }
  for (let lap = 2 * n - 1; lap >= 0; lap--) {
    const i = lap % n;
    const next = om[(i + 1) % n];
    om[i] = Math.min(om[i], Math.sqrt(next * next + dv2));
  }
  let revTime = 0;
  let held = 0;
  for (let i = 0; i < n; i++) {
    revTime += h / om[i];
    if (om[i] * rate[i] >= CCS_HELD * vSet) held++;
  }
  return { vSet, omega: om, avgRevPerSec: 1 / revTime, held: held / n };
}

/**
 * Highest cutting speed (mm/s) that can be held over the WHOLE revolution
 * with these limits (bisection over {@link planCcs}). Above it the cam can no
 * longer change speed fast enough (A accel) or reach the speed the nose needs.
 */
export function ccsConstMax(
  demand: SyncDemand,
  omegaMax: number,
  xAxis: AxisLimits,
  alphaDeg: number,
): number {
  let maxRate = 0;
  for (const r of demand.surfaceRate) maxRate = Math.max(maxRate, r);
  let lo = 0;
  let hi = Math.max(omegaMax * maxRate, 1e-3);
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (planCcs(demand, mid, omegaMax, xAxis, alphaDeg).held >= 1) lo = mid;
    else hi = mid;
  }
  return lo;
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

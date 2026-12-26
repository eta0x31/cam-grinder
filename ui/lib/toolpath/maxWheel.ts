import type { CamProfile } from "@/lib/profile";

/**
 * Chord length (mm) between the three points used to estimate the local
 * curvature. Long enough to average out the polygon facets of flattened DXF
 * arcs / splines, short enough to resolve small concave fillets.
 */
const CHORD_MM = 0.4;

/** Concave radii above this (mm) count as straight — no practical limit. */
const FLAT_LIMIT_MM = 10_000;

/**
 * Largest grinding-wheel radius (mm) that can still reproduce the cam profile.
 *
 * The cam can be turned so every surface point faces the wheel, so convex
 * parts never limit the wheel size. Concave (hollow) flanks, however, can only
 * be ground if the wheel fits into them: its radius must not exceed the
 * smallest concave radius of curvature of the profile. A larger wheel bridges
 * the hollow and leaves material behind.
 *
 * The curvature is estimated from the circle through three profile points
 * spaced {@link CHORD_MM} apart. Returns `null` if the profile has no concave
 * section (any wheel size works).
 */
export function maxWheelRadius(profile: CamProfile): number | null {
  const { radii } = profile;
  const n = radii.length;
  const binWidth = (2 * Math.PI) / n;

  let mean = 0;
  for (let i = 0; i < n; i++) mean += radii[i];
  mean /= n;
  if (!(mean > 0)) return null;
  const k = Math.max(1, Math.round(CHORD_MM / (mean * binWidth)));

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = radii[i] * Math.cos(i * binWidth);
    ys[i] = radii[i] * Math.sin(i * binWidth);
  }

  let minConcave = Infinity;
  for (let i = 0; i < n; i++) {
    const a = (i - k + n) % n;
    const c = (i + k) % n;
    const abx = xs[i] - xs[a];
    const aby = ys[i] - ys[a];
    const bcx = xs[c] - xs[i];
    const bcy = ys[c] - ys[i];
    // Points run counter-clockwise: a convex bend turns left (cross > 0).
    const cross = abx * bcy - aby * bcx;
    if (cross >= 0) continue;
    const ab = Math.hypot(abx, aby);
    const bc = Math.hypot(bcx, bcy);
    const ac = Math.hypot(xs[c] - xs[a], ys[c] - ys[a]);
    // Circumradius of the triangle a-b-c.
    const r = (ab * bc * ac) / (2 * -cross);
    if (r < minConcave) minConcave = r;
  }

  return minConcave < FLAT_LIMIT_MM ? minConcave : null;
}

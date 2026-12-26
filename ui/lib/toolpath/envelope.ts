/*
 * Grinding-wheel envelope for a linearly fed wheel.
 *
 * The cam rotates about the origin; the grinding wheel is a disk of radius R
 * whose center travels along the +X axis (the linear feed axis passes through
 * the rotation center). Because the wheel is round and large, the point it
 * actually grinds is NOT the cam point pointing straight at it — the contact
 * point slides across the wheel face. The wheel center distance for a given cam
 * rotation is therefore the envelope of the disk rolling against the profile:
 *
 *   d(phi) = max over surface points P of [ Px + sqrt(R^2 - Py^2) ]
 *
 * where P = (rho * cos(b + phi), rho * sin(b + phi)) is a profile point at cam
 * bin angle `b` rotated by `phi`, and rho is its (possibly allowance-inflated)
 * radius. The maximizing point is the contact point.
 *
 * This differs from a rocker/roller-follower CAM (which offsets along the
 * line between pivot and roller center) — here the feed is a straight line, so
 * the sqrt term handles the wheel curvature directly.
 */

let cosCache: Float64Array | null = null;
let sinCache: Float64Array | null = null;

function ensureTrig(bins: number): void {
  if (cosCache && cosCache.length === bins) return;
  cosCache = new Float64Array(bins);
  sinCache = new Float64Array(bins);
  for (let j = 0; j < bins; j++) {
    const a = (j / bins) * 2 * Math.PI;
    cosCache[j] = Math.cos(a);
    sinCache[j] = Math.sin(a);
  }
}

/** Coarse search stride (in bins) used before the local refinement. */
const COARSE_STRIDE = 12;

export interface WheelContact {
  /** Wheel-center distance from the rotation center (mm). */
  d: number;
  /** Cam bin index of the contact point. */
  bin: number;
  /**
   * Sub-bin position of the contact (−0.5..0.5 bins from `bin`), from a
   * parabola through the envelope term of the neighbouring bins. On a nose
   * the maximum is very flat, so the whole-bin argmax jitters by several bins.
   */
  frac: number;
}

/**
 * Compute the wheel-center distance and contact bin for one cam rotation angle.
 *
 * @param radii        Profile radius per bin (mm).
 * @param bins         Number of bins (radii.length).
 * @param phi          Cam rotation angle (radians).
 * @param allowance    Radial material allowance still present (mm).
 * @param wheelRadius  Grinding-wheel radius (mm).
 */
export function wheelContact(
  radii: Float64Array,
  bins: number,
  phi: number,
  allowance: number,
  wheelRadius: number,
): WheelContact {
  ensureTrig(bins);
  const cos = cosCache!;
  const sin = sinCache!;
  const cphi = Math.cos(phi);
  const sphi = Math.sin(phi);
  const r2 = wheelRadius * wheelRadius;

  // Evaluate the envelope term at a single cam bin.
  const evalBin = (j: number): number => {
    // cos(b + phi), sin(b + phi) via rotation of the cached unit vectors.
    const cw = cos[j] * cphi - sin[j] * sphi;
    if (cw <= 0) return -Infinity; // point is behind the wheel
    const sw = sin[j] * cphi + cos[j] * sphi;
    const rho = radii[j] + allowance;
    const y = rho * sw;
    const t = r2 - y * y;
    if (t < 0) return -Infinity; // outside the wheel's reach
    return rho * cw + Math.sqrt(t);
  };

  let best = -Infinity;
  let bestBin = 0;
  for (let j = 0; j < bins; j += COARSE_STRIDE) {
    const v = evalBin(j);
    if (v > best) {
      best = v;
      bestBin = j;
    }
  }
  // Refine around the best coarse sample.
  for (let k = -COARSE_STRIDE; k <= COARSE_STRIDE; k++) {
    const j = ((bestBin + k) % bins + bins) % bins;
    const v = evalBin(j);
    if (v > best) {
      best = v;
      bestBin = j;
    }
  }

  const vm = evalBin((bestBin - 1 + bins) % bins);
  const vp = evalBin((bestBin + 1) % bins);
  let frac = 0;
  const den = vm - 2 * best + vp;
  if (Number.isFinite(vm) && Number.isFinite(vp) && den < -1e-15) {
    frac = Math.max(-0.5, Math.min(0.5, (0.5 * (vm - vp)) / den));
  }
  return { d: best, bin: bestBin, frac };
}

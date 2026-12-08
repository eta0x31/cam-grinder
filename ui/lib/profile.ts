import type { Point } from "@/lib/types";

/** Number of angular bins (resolution of the polar lookup table). */
const BINS = 7200; // 0.05° per bin

/**
 * A cam profile expressed as radius-over-angle about the rotation center.
 * The rotation center is assumed to be the DXF origin (0, 0).
 */
export interface CamProfile {
  /** Radius in mm for each angular bin, index 0 == 0 rad. */
  radii: Float64Array;
  minRadius: number;
  maxRadius: number;
  /** Source outline points (centered on the rotation axis) for drawing. */
  outline: Point[];
  /** Outline polylines per source entity, for faithful drawing. */
  polylines: Point[][];
}

/** Sample the polar radius (mm) at an arbitrary angle (radians). */
export function radiusAt(profile: CamProfile, angleRad: number): number {
  const twoPi = 2 * Math.PI;
  let a = angleRad % twoPi;
  if (a < 0) a += twoPi;
  const f = (a / twoPi) * BINS;
  const i0 = Math.floor(f) % BINS;
  const i1 = (i0 + 1) % BINS;
  const frac = f - Math.floor(f);
  return profile.radii[i0] * (1 - frac) + profile.radii[i1] * frac;
}

/**
 * Build a polar cam profile from flattened DXF geometry.
 *
 * The radius of every angular bin is sampled EXACTLY at the bin's angle: the
 * ray from the origin at that angle is intersected with the outline segments
 * and the outermost hit is kept (the outermost surface is what a radially fed
 * grinding wheel touches). Taking the radius of whatever outline point happens
 * to fall into a bin instead would be off by up to r'·(bin width) on steep
 * flanks (~0.01 mm) — a ripple that shows up in the grind path and as bumps
 * in the X acceleration. Bins no segment covers fall back to the outermost
 * point inside them, remaining empty bins are interpolated.
 */
export function buildProfile(polylines: Point[][]): CamProfile {
  const radii = new Float64Array(BINS).fill(-1);
  const twoPi = 2 * Math.PI;
  const binWidth = twoPi / BINS;
  let minRadius = Infinity;
  let maxRadius = -Infinity;

  const outline: Point[] = [];
  for (const line of polylines) {
    for (const p of line) {
      outline.push(p);
      const r = Math.hypot(p.x, p.y);
      if (r < minRadius) minRadius = r;
      if (r > maxRadius) maxRadius = r;
    }
  }

  // Exact ray / segment intersections at every bin angle.
  for (const line of polylines) {
    for (let k = 0; k + 1 < line.length; k++) {
      const P = line[k];
      const Q = line[k + 1];
      const dx = Q.x - P.x;
      const dy = Q.y - P.y;
      let aP = Math.atan2(P.y, P.x);
      if (aP < 0) aP += twoPi;
      let span = Math.atan2(Q.y, Q.x) - aP;
      if (span > Math.PI) span -= twoPi;
      if (span < -Math.PI) span += twoPi;
      // Degenerate (passes through / near the origin): leave to the fallback.
      if (Math.abs(span) > Math.PI / 2) continue;
      const lo = Math.min(aP, aP + span);
      const hi = Math.max(aP, aP + span);
      // Bin j sits at angle j·binWidth; visit every bin angle in [lo, hi].
      for (let j = Math.ceil(lo / binWidth); j * binWidth <= hi; j++) {
        const th = j * binWidth;
        const ux = Math.cos(th);
        const uy = Math.sin(th);
        const denom = ux * dy - uy * dx; // cross(u, D)
        if (Math.abs(denom) < 1e-12) continue;
        const r = (P.x * dy - P.y * dx) / denom; // cross(P, D) / cross(u, D)
        if (!(r > 0)) continue;
        const bin = ((j % BINS) + BINS) % BINS;
        if (r > radii[bin]) radii[bin] = r;
      }
    }
  }

  // Fallback for bins no segment covered (e.g. isolated points).
  for (const p of outline) {
    let a = Math.atan2(p.y, p.x);
    if (a < 0) a += twoPi;
    const bin = Math.round(a / binWidth) % BINS;
    if (radii[bin] < 0) radii[bin] = Math.hypot(p.x, p.y);
  }

  // Fill empty bins by interpolating between the nearest filled neighbors,
  // wrapping around the circle.
  fillGaps(radii);

  return { radii, minRadius, maxRadius, outline, polylines };
}

function fillGaps(radii: Float64Array): void {
  const n = radii.length;
  // Find any filled bin to anchor the wrap-around search.
  let firstFilled = -1;
  for (let i = 0; i < n; i++) {
    if (radii[i] >= 0) {
      firstFilled = i;
      break;
    }
  }
  if (firstFilled === -1) return; // nothing to do (degenerate input)

  let i = 0;
  while (i < n) {
    if (radii[i] >= 0) {
      i++;
      continue;
    }
    // [start, end) is a run of empty bins; find its bounds with wrap-around.
    const start = i;
    let end = i;
    while (end < n && radii[end] < 0) end++;
    const prevIdx = (start - 1 + n) % n;
    const nextIdx = end % n;
    const prev = radii[prevIdx];
    const next = radii[nextIdx];
    const gap = end - start + 1;
    for (let j = start; j < end; j++) {
      const t = (j - start + 1) / gap;
      radii[j] = prev * (1 - t) + next * t;
    }
    i = end;
  }
}

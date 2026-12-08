import type { Point } from "@/lib/types";

/**
 * Evaluate a (possibly rational) B-spline / NURBS curve at parameter `t`
 * using De Boor's algorithm.
 *
 * @param t            Parameter value within the valid knot domain.
 * @param degree       Spline degree (p).
 * @param controlPoints Control points in order.
 * @param knots        Knot vector (length = controlPoints.length + degree + 1).
 * @param weights      Optional per-control-point weights (defaults to 1).
 */
function deBoor(
  t: number,
  degree: number,
  controlPoints: Point[],
  knots: number[],
  weights?: number[],
): Point {
  const n = controlPoints.length;
  const w = weights ?? controlPoints.map(() => 1);

  // Find the knot span index k such that knots[k] <= t < knots[k+1].
  let k = degree;
  while (k < n - 1 && t >= knots[k + 1]) k++;

  // Work in homogeneous coordinates (x*w, y*w, w) so weights are handled.
  const d: Array<[number, number, number]> = [];
  for (let j = 0; j <= degree; j++) {
    const cp = controlPoints[k - degree + j];
    const weight = w[k - degree + j];
    d[j] = [cp.x * weight, cp.y * weight, weight];
  }

  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const denom = knots[i + degree - r + 1] - knots[i];
      const alpha = denom === 0 ? 0 : (t - knots[i]) / denom;
      const prev = d[j - 1];
      const cur = d[j];
      d[j] = [
        prev[0] * (1 - alpha) + cur[0] * alpha,
        prev[1] * (1 - alpha) + cur[1] * alpha,
        prev[2] * (1 - alpha) + cur[2] * alpha,
      ];
    }
  }

  const [hx, hy, hw] = d[degree];
  return { x: hx / hw, y: hy / hw };
}

/**
 * Sample a B-spline / NURBS curve into a polyline of `samples` points spread
 * evenly across the valid parameter domain `[knots[degree], knots[n]]`.
 */
export function sampleSpline(
  degree: number,
  controlPoints: Point[],
  knots: number[],
  weights: number[] | undefined,
  samples: number,
): Point[] {
  const n = controlPoints.length;
  const tStart = knots[degree];
  const tEnd = knots[n];
  const out: Point[] = [];

  for (let i = 0; i <= samples; i++) {
    // Nudge slightly inside the domain at the very end to stay within the span.
    const t = tStart + ((tEnd - tStart) * i) / samples;
    const tClamped = Math.min(t, tEnd - 1e-9);
    out.push(deBoor(tClamped, degree, controlPoints, knots, weights));
  }

  return out;
}

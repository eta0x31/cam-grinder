import DxfParser from "dxf-parser";
import type { Point } from "@/lib/types";
import { sampleSpline } from "./spline";

/** How many points to sample along a spline when flattening to a polyline. */
const SPLINE_SAMPLES = 8000;
/** Angular step (radians) used when flattening arcs and circles. */
const ARC_STEP = (2 * Math.PI) / 720;

/** Result of flattening a DXF document into drawable polylines. */
export interface DxfGeometry {
  /** Each entity flattened to an ordered list of points (mm). */
  polylines: Point[][];
  /** All points merged (used for the polar profile). */
  points: Point[];
}

function sampleArc(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): Point[] {
  let sweep = endAngle - startAngle;
  while (sweep < 0) sweep += 2 * Math.PI;
  const steps = Math.max(2, Math.ceil(sweep / ARC_STEP));
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (sweep * i) / steps;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

/**
 * Parse DXF text and flatten every supported entity into polylines.
 * Supports SPLINE, LINE, LWPOLYLINE, POLYLINE, ARC and CIRCLE — enough to
 * cover the cam outlines exported by common CAD tools.
 */
export function parseDxf(text: string): DxfGeometry {
  const parser = new DxfParser();
  // parseSync throws on malformed input; let the caller surface the message.
  const dxf = parser.parseSync(text);
  const polylines: Point[][] = [];

  const entities = (dxf?.entities ?? []) as unknown as Array<
    Record<string, unknown>
  >;

  for (const e of entities) {
    const type = e.type as string;

    switch (type) {
      case "SPLINE": {
        const controlPoints = (e.controlPoints as Point[]) ?? [];
        const knots = (e.knotValues as number[]) ?? [];
        const degree = (e.degreeOfSplineCurve as number) ?? 3;
        const weights = e.weights as number[] | undefined;
        if (controlPoints.length > degree && knots.length >= controlPoints.length + degree + 1) {
          polylines.push(
            sampleSpline(degree, controlPoints, knots, weights, SPLINE_SAMPLES),
          );
        }
        break;
      }
      case "LINE": {
        const v = (e.vertices as Point[]) ?? [];
        if (v.length >= 2) polylines.push([v[0], v[1]]);
        break;
      }
      case "LWPOLYLINE":
      case "POLYLINE": {
        const v = (e.vertices as Point[]) ?? [];
        if (v.length >= 2) {
          const pts = v.map((p) => ({ x: p.x, y: p.y }));
          if (e.shape === true || e.closed === true) pts.push(pts[0]);
          polylines.push(pts);
        }
        break;
      }
      case "ARC": {
        const c = e.center as Point;
        polylines.push(
          sampleArc(
            c.x,
            c.y,
            e.radius as number,
            e.startAngle as number,
            e.endAngle as number,
          ),
        );
        break;
      }
      case "CIRCLE": {
        const c = e.center as Point;
        polylines.push(sampleArc(c.x, c.y, e.radius as number, 0, 2 * Math.PI));
        break;
      }
      default:
        break;
    }
  }

  const points = polylines.flat();
  return { polylines, points };
}

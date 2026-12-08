"use client";

/**
 * Minimal SVG seven-segment display. Renders a numeric string (digits, a
 * decimal point and a leading minus sign) as classic lit/unlit segments so the
 * axis readouts look like a machine's DRO from across the workshop.
 */

// Per-digit geometry (one cell). Segments are drawn as elongated hexagons so
// the lit shapes have the slightly tapered look of a real seven-segment LCD.
const W = 34;
const H = 60;
const T = 7; // segment thickness
const P = 4; // padding from the cell edge
const G = 1.5; // gap between adjacent segments

const X_LEFT = P;
const X_RIGHT = W - P;
const Y_TOP = P;
const Y_MID = H / 2;
const Y_BOT = H - P;

/** Horizontal segment centered on `yc`, spanning the cell width. */
function hseg(yc: number): string {
  const x0 = X_LEFT + G;
  const x1 = X_RIGHT - G;
  const h = T / 2;
  return [
    [x0, yc],
    [x0 + h, yc - h],
    [x1 - h, yc - h],
    [x1, yc],
    [x1 - h, yc + h],
    [x0 + h, yc + h],
  ]
    .map((p) => p.join(","))
    .join(" ");
}

/** Vertical segment centered on `xc`, spanning `y0`..`y1`. */
function vseg(xc: number, y0: number, y1: number): string {
  const yy0 = y0 + G;
  const yy1 = y1 - G;
  const h = T / 2;
  return [
    [xc, yy0],
    [xc + h, yy0 + h],
    [xc + h, yy1 - h],
    [xc, yy1],
    [xc - h, yy1 - h],
    [xc - h, yy0 + h],
  ]
    .map((p) => p.join(","))
    .join(" ");
}

const SEGMENTS = {
  a: hseg(Y_TOP),
  g: hseg(Y_MID),
  d: hseg(Y_BOT),
  f: vseg(X_LEFT, Y_TOP, Y_MID),
  b: vseg(X_RIGHT, Y_TOP, Y_MID),
  e: vseg(X_LEFT, Y_MID, Y_BOT),
  c: vseg(X_RIGHT, Y_MID, Y_BOT),
} as const;

type SegKey = keyof typeof SEGMENTS;

// Which segments are lit for each supported character.
const DIGIT_MAP: Record<string, SegKey[]> = {
  "0": ["a", "b", "c", "d", "e", "f"],
  "1": ["b", "c"],
  "2": ["a", "b", "g", "e", "d"],
  "3": ["a", "b", "g", "c", "d"],
  "4": ["f", "g", "b", "c"],
  "5": ["a", "f", "g", "c", "d"],
  "6": ["a", "f", "g", "e", "d", "c"],
  "7": ["a", "b", "c"],
  "8": ["a", "b", "c", "d", "e", "f", "g"],
  "9": ["a", "b", "c", "d", "f", "g"],
  "-": ["g"],
  " ": [],
};

const ON = "var(--color-accent)";
const OFF = "rgba(159,176,192,0.10)";

function Digit({ char }: { char: string }) {
  const lit = new Set(DIGIT_MAP[char] ?? []);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-full w-auto"
      style={{ aspectRatio: `${W} / ${H}` }}
    >
      {(Object.keys(SEGMENTS) as SegKey[]).map((key) => (
        <polygon
          key={key}
          points={SEGMENTS[key]}
          fill={lit.has(key) ? ON : OFF}
        />
      ))}
    </svg>
  );
}

/** A decimal point rendered in a narrow cell. */
function Dot() {
  return (
    <svg
      viewBox={`0 0 ${T + 4} ${H}`}
      className="h-full w-auto"
      style={{ aspectRatio: `${T + 4} / ${H}` }}
    >
      <circle cx={(T + 4) / 2} cy={Y_BOT} r={T / 2} fill={ON} />
    </svg>
  );
}

export function SevenSegment({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  const chars = value.split("");
  return (
    <div className={`flex items-stretch gap-[2px] ${className}`}>
      {chars.map((ch, i) =>
        ch === "." ? (
          <Dot key={i} />
        ) : (
          <Digit key={i} char={ch} />
        ),
      )}
    </div>
  );
}

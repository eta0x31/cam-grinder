"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { MachineController } from "@/lib/machine/useMachine";

interface MachineViewProps {
  machine: MachineController;
  /** Pressed the on-screen E-stop. */
  onEstop: () => void;
}

/** E-stop button edge length and the gap around it, in rem. */
const ESTOP_REM = 4.5;
const GAP_REM = 1;
/** Corner radius of the frame (rounded-2xl), in rem. */
const RADIUS_REM = 1;

/**
 * Right-hand machine visualization. The actual drawing is done by the machine
 * controller's render loop straight onto this canvas; this component only owns
 * the canvas element. Before a DXF is loaded the canvas shows a placeholder cam
 * (circle + arrow).
 *
 * The bottom-right corner is notched out for the square soft E-stop button: the
 * frame and the canvas follow an L-shaped outline (SVG path, also used as the
 * canvas clip-path) so the view flows around the button.
 */
export function MachineView({ machine, onEstop }: MachineViewProps) {
  const { registerCanvas, state } = machine;
  const boxRef = useRef<HTMLDivElement>(null);
  const [shape, setShape] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const { width, height } = el.getBoundingClientRect();
      setShape(
        notchedFrame(width, height, RADIUS_REM * rem, (ESTOP_REM + GAP_REM) * rem),
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={boxRef} className="relative min-h-0 w-full flex-1">
      <canvas
        ref={registerCanvas}
        className="absolute inset-0 h-full w-full"
        style={shape ? { clipPath: `path("${shape}")` } : undefined}
      />
      {shape && (
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          aria-hidden
        >
          <path d={shape} fill="none" className="stroke-border" strokeWidth="1" />
        </svg>
      )}
      <EstopButton active={state.estop != null} onPress={onEstop} />
    </div>
  );
}

/**
 * Square soft E-stop: a red mushroom on a yellow plate. Latches the machine in
 * the E-stop state (reset happens in the E-stop panel, not here).
 */
function EstopButton({ active, onPress }: { active: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      aria-label="Emergency stop"
      onClick={onPress}
      style={{ width: `${ESTOP_REM}rem`, height: `${ESTOP_REM}rem` }}
      className={`absolute right-0 bottom-0 flex items-center justify-center rounded-xl bg-warning p-2 shadow-lg transition-transform active:scale-95 ${
        active ? "ring-4 ring-danger" : ""
      }`}
    >
      <span
        className={`flex h-full w-full items-center justify-center rounded-full border-4 border-[#7f1d1d] text-center text-[0.6rem] leading-tight font-black tracking-wide text-white ${
          active ? "animate-pulse bg-[#b91c1c]" : "bg-[#dc2626]"
        }`}
      >
        {active ? (
          <>
            E-STOP
            <br />
            ACTIVE
          </>
        ) : (
          "E-STOP"
        )}
      </span>
    </button>
  );
}

/**
 * Outline of a w×h box with rounded corners (radius r) whose bottom-right
 * corner has a square notch of edge n cut out (also rounded, concave at the
 * inner corner). Inset half a pixel so a 1 px stroke stays crisp.
 */
function notchedFrame(w: number, h: number, r: number, n: number): string {
  const i = 0.5;
  const L = i;
  const T = i;
  const R = w - i;
  const B = h - i;
  const nx = R - n; // notch left edge
  const ny = B - n; // notch top edge
  // Not enough room for a notch (tiny view): plain rounded rectangle.
  if (nx - L < 2 * r || ny - T < 2 * r) {
    return [
      `M ${L + r} ${T}`,
      `H ${R - r} A ${r} ${r} 0 0 1 ${R} ${T + r}`,
      `V ${B - r} A ${r} ${r} 0 0 1 ${R - r} ${B}`,
      `H ${L + r} A ${r} ${r} 0 0 1 ${L} ${B - r}`,
      `V ${T + r} A ${r} ${r} 0 0 1 ${L + r} ${T} Z`,
    ].join(" ");
  }
  return [
    `M ${L + r} ${T}`,
    `H ${R - r} A ${r} ${r} 0 0 1 ${R} ${T + r}`,
    `V ${ny - r} A ${r} ${r} 0 0 1 ${R - r} ${ny}`,
    `H ${nx + r} A ${r} ${r} 0 0 0 ${nx} ${ny + r}`,
    `V ${B - r} A ${r} ${r} 0 0 1 ${nx - r} ${B}`,
    `H ${L + r} A ${r} ${r} 0 0 1 ${L} ${B - r}`,
    `V ${T + r} A ${r} ${r} 0 0 1 ${L + r} ${T} Z`,
  ].join(" ");
}

"use client";

import { useEffect, useRef } from "react";

/**
 * Hold ramp: repeating starts at this many steps per second and doubles every
 * {@link HOLD_DOUBLING_SEC} until the row's `maxRate` is reached — fine steps
 * first, fast travel when held longer. Identical for every jog row.
 */
const HOLD_START_STEPS_PER_SEC = 4;
const HOLD_DOUBLING_SEC = 0.6;

/**
 * Single press-and-hold jog button. Every row (axes, rotation speed, feed,
 * infeed) behaves the same way, driven by the selected resolution `step`:
 *  - press → exactly ONE step, immediately on finger down
 *  - hold  → after `holdDelayMs`, repeated steps whose rate accelerates
 *            (exponentially) up to `maxRate` units/s, until release
 *
 * `onStep` always receives a whole multiple of `step` (signed), so values move
 * on the same grid as a handwheel detent.
 *
 * The step fires on DOWN because the panel's touch controller reports the
 * finger lift 0.3–1 s late (see FastTap). For the same reason the hold delay is
 * long: a quick tap whose lift is reported late must not turn into a hold.
 *
 * Release is detected via window-level pointerup/pointercancel listeners (not
 * pointer capture), so the button can never get "stuck" when the pointer is
 * released off the element — a failure mode seen in the touch emulator.
 */
export function JogButton({
  dir,
  step,
  maxRate,
  onStep,
  disabled = false,
  holdDelayMs = 700,
  sizeClass = "h-20 w-20 text-4xl rounded-2xl",
  children,
}: {
  dir: 1 | -1;
  /** Amount of one step (the selected resolution), in the row's units. */
  step: number;
  /** Maximum hold speed in the row's units per second. */
  maxRate: number;
  onStep: (amount: number) => void;
  disabled?: boolean;
  holdDelayMs?: number;
  sizeClass?: string;
  children: React.ReactNode;
}) {
  // Latest props for the hold loop (which outlives the render that started it).
  const latest = useRef({ dir, step, maxRate, onStep });
  useEffect(() => {
    latest.current = { dir, step, maxRate, onStep };
  });

  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frame = useRef<number | null>(null);
  const pressed = useRef(false);
  // Ends the active press from anywhere (also used for unmount cleanup).
  const activeEnd = useRef<(() => void) | null>(null);

  const startHold = () => {
    const t0 = performance.now();
    let last = t0;
    // Start with a full step pending so repeating begins right away.
    let pending = 1;
    const tick = (now: number) => {
      const { dir: d, step: s, maxRate: cap, onStep: emit } = latest.current;
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const held = (now - t0) / 1000;
      const stepsPerSec = Math.min(
        HOLD_START_STEPS_PER_SEC * 2 ** (held / HOLD_DOUBLING_SEC),
        cap / s,
      );
      pending += stepsPerSec * dt;
      const whole = Math.floor(pending);
      if (whole > 0) {
        pending -= whole;
        emit(d * whole * s);
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const begin = (e: React.PointerEvent) => {
    if (disabled || pressed.current) return;
    e.preventDefault();
    pressed.current = true;

    function end() {
      if (!pressed.current) return;
      pressed.current = false;
      if (holdTimer.current) {
        clearTimeout(holdTimer.current);
        holdTimer.current = null;
      }
      if (frame.current != null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      activeEnd.current = null;
    }

    activeEnd.current = end;
    onStep(dir * step);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      startHold();
    }, holdDelayMs);
  };

  // Stop repeating if the button unmounts or gets disabled mid-hold.
  useEffect(() => () => activeEnd.current?.(), []);
  useEffect(() => {
    if (disabled) activeEnd.current?.();
  }, [disabled]);

  return (
    <button
      type="button"
      data-tap="native"
      disabled={disabled}
      onPointerDown={begin}
      className={`flex shrink-0 items-center justify-center bg-surface-2 font-bold text-text transition-all duration-75 select-none hover:border-accent active:bg-accent active:text-bg disabled:pointer-events-none disabled:opacity-40 border border-border ${sizeClass}`}
    >
      {children}
    </button>
  );
}

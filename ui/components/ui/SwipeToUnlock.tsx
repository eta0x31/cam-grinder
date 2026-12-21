"use client";

import { useRef, useState } from "react";
import { Icon } from "./Icon";

interface SwipeToUnlockProps {
  label: string;
  onUnlock: () => void;
}

/** Fraction of the track the knob must travel to unlock. */
const UNLOCK_AT = 0.92;

/**
 * "Slide to unlock" (classic phone style): drag the knob from left to right
 * to confirm a deliberate action. Letting go early springs it back. A plain
 * tap does nothing, so it cannot be triggered by accident.
 *
 * Pointer events with capture, so the drag keeps tracking when the finger
 * leaves the knob; `touch-action: none` stops the browser from turning the
 * swipe into a scroll / navigation gesture.
 */
export function SwipeToUnlock({ label, onUnlock }: SwipeToUnlockProps) {
  const track = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startX: number; max: number } | null>(null);
  const [offset, setOffset] = useState(0);
  const [max, setMax] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [done, setDone] = useState(false);

  const maxTravel = () => {
    const t = track.current;
    const k = knob.current;
    if (!t || !k) return 1;
    const pad = k.offsetLeft; // same inset on both sides
    return Math.max(1, t.clientWidth - k.offsetWidth - 2 * pad);
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (done) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const m = maxTravel();
    drag.current = { startX: e.clientX - offset, max: m };
    setMax(m);
    setDragging(true);
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setOffset(Math.max(0, Math.min(d.max, e.clientX - d.startX)));
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (offset >= d.max * UNLOCK_AT) {
      setOffset(d.max);
      setDone(true);
      onUnlock();
    } else {
      setOffset(0);
    }
  };

  const progress = Math.min(1, offset / max);

  return (
    <div
      ref={track}
      className="relative h-20 w-full select-none overflow-hidden rounded-full border border-border bg-bg"
      style={{ touchAction: "none" }}
    >
      {/* Trail behind the knob. */}
      <div
        className="absolute inset-y-0 left-0 rounded-full bg-warning/25"
        style={{
          width: `calc(${offset}px + 4.5rem)`,
          transition: dragging ? "none" : "width 250ms ease-out",
        }}
      />
      <span
        className="swipe-shimmer pointer-events-none absolute inset-0 flex items-center justify-center pl-16 text-xl font-semibold tracking-wide"
        style={{ opacity: Math.max(0, 1 - progress * 1.6) }}
      >
        {label}
      </span>
      <div
        ref={knob}
        role="slider"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        className="absolute top-1.5 left-1.5 flex h-[calc(100%-0.75rem)] aspect-square cursor-grab items-center justify-center rounded-full bg-warning text-3xl text-bg shadow-lg"
        style={{
          transform: `translateX(${offset}px)`,
          transition: dragging ? "none" : "transform 250ms ease-out",
        }}
      >
        <Icon name={done ? "unlock" : "arrowRight"} className="h-[45%] w-[45%]" strokeWidth={2.25} />
      </div>
    </div>
  );
}

"use client";

import { useEffect, useRef } from "react";
import type { MachineController } from "@/lib/machine/useMachine";

/** Seconds of history shown in the scrolling window. */
const WINDOW_S = 8;
/** Sample rate of the ring buffers (Hz). */
const SAMPLE_HZ = 60;
const CAPACITY = WINDOW_S * SAMPLE_HZ;
/** Refresh rate of the numeric readouts (Hz) — slower so digits are readable. */
const TEXT_HZ = 8;

interface Channel {
  label: string;
  unit: string;
  decimals: number;
  /** Smallest vertical half-range, so a resting axis doesn't show noise. */
  floor: number;
  /** CSS custom property holding the trace color. */
  colorVar: string;
  fallbackColor: string;
}

const CHANNELS: [Channel, Channel] = [
  {
    label: "X speed",
    unit: "mm/s",
    decimals: 1,
    floor: 1,
    colorVar: "--color-accent",
    fallbackColor: "#2dd4bf",
  },
  {
    label: "X accel",
    unit: "mm/s²",
    decimals: 0,
    floor: 5,
    colorVar: "--color-warning",
    fallbackColor: "#fbbf24",
  },
];

/**
 * Live scrolling graphs of the X-axis speed and acceleration, each with its
 * current numeric value and the share of the X axis limit it uses. The axis
 * limit is drawn as a dashed red line once the trace's range reaches it.
 * Samples the controller at animation-frame rate into ring buffers; no React
 * re-renders (the numbers are written straight into the DOM).
 */
export function XAxisGraph({ machine }: { machine: MachineController }) {
  const { getXSpeed, getXAccel, limits } = machine;
  const maxSpeed = limits.xAxis.maxSpeed;
  const maxAccel = limits.xAxis.maxAccel;

  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>([null, null]);
  const valueRefs = useRef<(HTMLSpanElement | null)[]>([null, null]);
  const pctRefs = useRef<(HTMLSpanElement | null)[]>([null, null]);
  const buffers = useRef([
    new Float64Array(CAPACITY),
    new Float64Array(CAPACITY),
  ]);
  const head = useRef(0);
  const filled = useRef(0);

  useEffect(() => {
    const getters = [getXSpeed, getXAccel];
    const limitsOf = [maxSpeed, maxAccel];
    let raf = 0;
    let lastSample = 0;
    let lastText = 0;
    const interval = 1000 / SAMPLE_HZ;

    const frame = (now: number) => {
      if (now - lastSample >= interval) {
        lastSample = now;
        for (let c = 0; c < 2; c++) {
          buffers.current[c][head.current] = getters[c]();
        }
        head.current = (head.current + 1) % CAPACITY;
        if (filled.current < CAPACITY) filled.current++;
      }
      if (now - lastText >= 1000 / TEXT_HZ) {
        lastText = now;
        for (let c = 0; c < 2; c++) {
          const v = getters[c]();
          const ch = CHANNELS[c];
          const vEl = valueRefs.current[c];
          const pEl = pctRefs.current[c];
          // Avoid "-0.0" flicker on a resting axis.
          const shown = Math.abs(v) < 0.5 * 10 ** -ch.decimals ? 0 : v;
          if (vEl) vEl.textContent = shown.toFixed(ch.decimals);
          if (pEl) {
            const pct = (Math.abs(v) / limitsOf[c]) * 100;
            pEl.textContent = `${pct.toFixed(0)}%`;
            pEl.dataset.over = pct > 100 ? "1" : "0";
          }
        }
      }
      for (let c = 0; c < 2; c++) draw(c);
      raf = requestAnimationFrame(frame);
    };

    const draw = (c: number) => {
      const canvas = canvasRefs.current[c];
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const ch = CHANNELS[c];
      const limit = limitsOf[c];

      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const wPx = Math.round(rect.width * dpr);
      const hPx = Math.round(rect.height * dpr);
      if (canvas.width !== wPx || canvas.height !== hPx) {
        canvas.width = wPx;
        canvas.height = hPx;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;
      ctx.clearRect(0, 0, w, h);

      const n = filled.current;
      const buf = buffers.current[c];
      const start = (head.current - n + CAPACITY) % CAPACITY;

      // Symmetric auto-scale around zero with a floor.
      let peak = ch.floor;
      for (let i = 0; i < n; i++) {
        const v = Math.abs(buf[(start + i) % CAPACITY]);
        if (v > peak) peak = v;
      }
      const range = peak * 1.1;
      const scaleY = h / 2 / range;
      const mid = h / 2;

      // Zero baseline.
      ctx.strokeStyle = "rgba(159,176,192,0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(w, mid);
      ctx.stroke();

      // Axis limit (only when the trace range reaches it).
      if (limit <= range) {
        ctx.strokeStyle = "rgba(248,113,113,0.8)";
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        for (const s of [1, -1]) {
          const y = mid - s * limit * scaleY;
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (n > 1) {
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const x = (i / (CAPACITY - 1)) * w;
          const y = mid - buf[(start + i) % CAPACITY] * scaleY;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        // Canvas can't resolve CSS variables itself — read the theme token.
        ctx.strokeStyle =
          getComputedStyle(canvas).getPropertyValue(ch.colorVar).trim() ||
          ch.fallbackColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Scale label.
      ctx.fillStyle = "rgba(159,176,192,0.7)";
      ctx.font = "16px ui-monospace, monospace";
      ctx.fillText(`±${peak.toFixed(peak < 10 ? 1 : 0)}`, 6, 16);
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [getXSpeed, getXAccel, maxSpeed, maxAccel]);

  const limitsShown = [maxSpeed, maxAccel];

  return (
    <div
      className="grid grid-cols-2 gap-6 rounded-xl border border-border bg-surface-2/40 px-4 py-3"
      title={`Dashed red line = X limit (${maxSpeed} mm/s, ${maxAccel} mm/s²)`}
    >
      {CHANNELS.map((ch, c) => (
        <div key={ch.label} className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap font-mono text-xs tabular-nums">
            <span className="shrink-0 font-sans font-semibold uppercase tracking-wide text-muted">
              {ch.label}
            </span>
            <span className="ml-auto shrink-0 text-base font-semibold text-text">
              {/* Fixed width ("-150.0" / "-500") so the row never reflows. */}
              <span
                className={`inline-block text-right ${ch.decimals > 0 ? "w-[6ch]" : "w-[5ch]"}`}
                ref={(el) => {
                  valueRefs.current[c] = el;
                }}
              >
                0
              </span>{" "}
              <span className="text-xs font-normal text-muted">{ch.unit}</span>
            </span>
            <span
              ref={(el) => {
                pctRefs.current[c] = el;
              }}
              className="w-[4ch] shrink-0 text-right text-muted data-[over=1]:font-semibold data-[over=1]:text-danger"
              title={`of the X limit (${limitsShown[c]} ${ch.unit})`}
            >
              0%
            </span>
          </div>
          <canvas
            ref={(el) => {
              canvasRefs.current[c] = el;
            }}
            className="h-16 w-full"
          />
        </div>
      ))}
    </div>
  );
}

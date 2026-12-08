"use client";

import { useEffect, useRef, useState } from "react";

interface NumpadProps {
  /** Title shown above the display (e.g. the field label). */
  title: string;
  /** Unit label shown next to the value. */
  unit?: string;
  /** Initial value to populate the display with. */
  initialValue: number;
  /** Allow a decimal point. */
  allowDecimal?: boolean;
  /** Allow negative values. */
  allowNegative?: boolean;
  /** Label of the confirm button (default "OK"). */
  confirmLabel?: string;
  /** Optional content shown between the display and the keys. */
  children?: React.ReactNode;
  onConfirm: (value: number) => void;
  onCancel: () => void;
}

const KEYS = ["7", "8", "9", "4", "5", "6", "1", "2", "3"];

type Tone = "secondary" | "ghost" | "primary";

/**
 * Numeric keypad overlay. Appears whenever a number must be entered so the
 * operator never needs the on-screen OS keyboard.
 *
 * Its dimensions are in fixed pixels / viewport units (not rem) so it keeps a
 * predictable size independent of the global ~200% root font scale used to
 * enlarge the rest of the touch UI. It fills most of the screen height, leaving
 * a small margin top and bottom.
 */
export function Numpad({
  title,
  unit,
  initialValue,
  allowDecimal = true,
  allowNegative = false,
  confirmLabel = "OK",
  children,
  onConfirm,
  onCancel,
}: NumpadProps) {
  // Seed from the current value, trimming floating-point noise (e.g. a stored
  // 45.00000000000001 becomes "45") so the display does not start absurdly long.
  const [text, setText] = useState<string>(() =>
    Number.isFinite(initialValue) ? String(Number(initialValue.toFixed(6))) : "0",
  );

  // The seeded value is "selected": the first digit typed REPLACES it instead
  // of being appended (like a selected text field). Backspace / ± edit it.
  const [fresh, setFresh] = useState(true);

  const displayRef = useRef<HTMLDivElement>(null);

  const parse = (s: string): number => {
    const v = Number.parseFloat(s);
    return Number.isFinite(v) ? v : 0;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
      if (e.key === "Enter") onConfirm(parse(text));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [text, onCancel, onConfirm]);

  // Keep the newest digits in view when a long number scrolls past the display.
  useEffect(() => {
    const el = displayRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [text]);

  const press = (k: string) => {
    const replace = fresh;
    setFresh(false);
    setText((prev) => {
      if (replace) return k === "." ? "0." : k;
      if (prev === "0" && k !== ".") return k;
      if (k === "." && prev.includes(".")) return prev;
      return prev + k;
    });
  };

  const backspace = () => {
    setFresh(false);
    setText((prev) =>
      prev.length <= 1 || (prev.length === 2 && prev.startsWith("-"))
        ? "0"
        : prev.slice(0, -1),
    );
  };
  const clear = () => {
    setFresh(false);
    setText("0");
  };
  const toggleSign = () => {
    setFresh(false);
    setText((prev) => (prev.startsWith("-") ? prev.slice(1) : "-" + prev));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-[4vh]">
      <div className="flex h-full w-[min(92vw,680px)] flex-col gap-3 rounded-2xl border border-border bg-surface p-5 shadow-2xl">
        <div className="text-[18px] text-muted">{title}</div>

        <div className="flex items-baseline gap-2 rounded-xl bg-bg px-4 py-4">
          <div
            ref={displayRef}
            className="min-w-0 flex-1 overflow-x-auto text-right"
          >
            <span
              className={`whitespace-nowrap rounded-md px-1 font-mono text-[40px] leading-none tabular-nums ${
                fresh ? "bg-accent/30" : ""
              }`}
            >
              {text}
            </span>
          </div>
          {unit && (
            <span className="shrink-0 text-[18px] text-muted">{unit}</span>
          )}
        </div>

        {children}

        <div className="grid flex-1 grid-cols-3 grid-rows-4 gap-3">
          {KEYS.map((k) => (
            <Key key={k} onClick={() => press(k)}>
              {k}
            </Key>
          ))}
          {allowNegative ? <Key onClick={toggleSign}>±</Key> : <span />}
          <Key onClick={() => press("0")}>0</Key>
          {allowDecimal ? <Key onClick={() => press(".")}>.</Key> : <span />}
        </div>

        <div className="grid h-[72px] shrink-0 grid-cols-2 gap-3">
          <Key tone="ghost" onClick={backspace}>
            ⌫
          </Key>
          <Key tone="ghost" onClick={clear}>
            C
          </Key>
        </div>

        <div className="grid h-[76px] shrink-0 grid-cols-2 gap-3">
          <Key tone="ghost" onClick={onCancel}>
            Cancel
          </Key>
          <Key tone="primary" onClick={() => onConfirm(parse(text))}>
            {confirmLabel}
          </Key>
        </div>
      </div>
    </div>
  );
}

const TONES: Record<Tone, string> = {
  secondary: "bg-surface-2 text-text border border-border active:bg-surface",
  ghost: "bg-transparent text-text border border-border active:bg-surface-2",
  primary: "bg-accent text-bg font-bold active:bg-accent-strong",
};

function Key({
  children,
  onClick,
  tone = "secondary",
}: {
  children: React.ReactNode;
  onClick: () => void;
  tone?: Tone;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-full w-full items-center justify-center rounded-xl text-[26px] font-semibold transition-all duration-75 ${TONES[tone]}`}
    >
      {children}
    </button>
  );
}

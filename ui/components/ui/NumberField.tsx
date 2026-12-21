"use client";

import { useState } from "react";
import { Numpad } from "./Numpad";

interface NumberFieldProps {
  label: string;
  value: number;
  unit?: string;
  /** Hint shown under the label (e.g. the physical meaning of the value). */
  hint?: string;
  allowDecimal?: boolean;
  allowNegative?: boolean;
  /** Decimal places used when displaying the value. */
  decimals?: number;
  onChange: (value: number) => void;
}

/**
 * A tappable value tile. Tapping it opens the full-screen {@link Numpad};
 * there is no reliance on the OS keyboard, which suits a kiosk touchscreen.
 */
export function NumberField({
  label,
  value,
  unit,
  hint,
  allowDecimal = true,
  allowNegative = false,
  decimals = 2,
  onChange,
}: NumberFieldProps) {
  const [open, setOpen] = useState(false);

  const display = Number.isFinite(value)
    ? value.toFixed(allowDecimal ? decimals : 0)
    : "0";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-4 rounded-xl border border-border bg-surface-2 px-4 py-3 text-left transition-colors hover:border-accent active:bg-surface"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted">
            {label}
          </span>
          {hint && <span className="text-xs text-muted">{hint}</span>}
        </span>
        <span className="flex shrink-0 items-baseline gap-2 whitespace-nowrap">
          <span className="font-mono text-2xl tabular-nums text-text">
            {display}
          </span>
          {unit && <span className="text-sm text-muted">{unit}</span>}
        </span>
      </button>

      {open && (
        <Numpad
          title={label}
          unit={unit}
          initialValue={value}
          allowDecimal={allowDecimal}
          allowNegative={allowNegative}
          onCancel={() => setOpen(false)}
          onConfirm={(v) => {
            onChange(v);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

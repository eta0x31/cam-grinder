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
        className="flex w-full flex-col rounded-2xl border border-border bg-surface p-4 text-left transition-colors hover:border-accent active:bg-surface-2"
      >
        <span className="text-base text-muted">{label}</span>
        {hint && <span className="mt-0.5 text-xs text-muted/70">{hint}</span>}
        <span className="mt-2 flex items-baseline gap-2">
          <span className="font-mono text-3xl tabular-nums text-text">
            {display}
          </span>
          {unit && <span className="text-lg text-muted">{unit}</span>}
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

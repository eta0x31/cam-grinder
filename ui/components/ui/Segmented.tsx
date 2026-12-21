"use client";

import { Icon, type IconName } from "./Icon";

export interface SegmentOption<T extends string> {
  id: T;
  label: string;
  icon?: IconName;
}

/**
 * Segmented control: a few mutually exclusive options in one pill-shaped
 * track, the selected one tinted and outlined in the accent colour (a solid
 * accent fill stays reserved for the primary action of a screen). Used for every
 * one-of-N choice (rotation direction, units, test direction), so they all
 * look and behave the same.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
  className = "",
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
  /** md = regular action height, sm = compact (inside dense cards). */
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`flex gap-1 rounded-xl border border-border bg-bg p-1 ${className}`}
    >
      {options.map((o) => {
        const selected = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(o.id)}
            className={[
              "flex min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 font-semibold transition-colors",
              size === "md" ? "min-h-12 text-lg" : "min-h-10 text-base",
              selected
                ? "bg-accent/15 text-accent ring-2 ring-inset ring-accent"
                : "text-muted active:bg-surface-2",
            ].join(" ")}
          >
            {o.icon && <Icon name={o.icon} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

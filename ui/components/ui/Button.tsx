"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-accent text-bg hover:bg-accent-strong active:bg-accent-strong font-semibold",
  secondary:
    "bg-surface-2 text-text border border-border hover:border-accent active:bg-surface font-medium",
  ghost:
    "bg-transparent text-text border border-border hover:border-accent active:bg-surface-2 font-medium",
  danger:
    "bg-danger text-bg hover:brightness-110 active:brightness-95 font-semibold",
};

/**
 * Three heights only: sm for toolbars / dialog headers, md for every regular
 * action, lg for the one dominant action of a screen.
 */
const SIZES: Record<Size, string> = {
  sm: "min-h-12 px-4 text-base gap-2 rounded-xl",
  md: "min-h-14 px-5 text-lg gap-2.5 rounded-xl",
  lg: "min-h-20 px-7 text-2xl gap-3 rounded-2xl",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** Leading icon from the shared icon set. */
  icon?: IconName;
  children: ReactNode;
}

/**
 * Large, high-contrast button sized for finger taps. Labels never wrap: a
 * button label is one short line (use abbreviations such as CW / CCW where
 * space is tight), so every button of a row keeps the same height.
 */
export function Button({
  variant = "primary",
  size = "md",
  icon,
  className = "",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      className={`inline-flex min-w-0 items-center justify-center whitespace-nowrap leading-tight transition-all duration-75 disabled:pointer-events-none disabled:opacity-40 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

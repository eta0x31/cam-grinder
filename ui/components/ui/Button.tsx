"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-accent text-bg hover:bg-accent-strong active:bg-accent-strong font-bold",
  secondary:
    "bg-surface-2 text-text border border-border hover:border-accent active:bg-surface",
  ghost: "bg-transparent text-text border border-border hover:border-accent",
  danger: "bg-danger text-bg hover:brightness-110 active:brightness-95 font-bold",
};

const SIZES: Record<Size, string> = {
  md: "min-h-14 px-5 text-lg rounded-xl",
  lg: "min-h-20 px-7 text-2xl rounded-2xl",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}

/** Large, high-contrast button sized for finger taps. */
export function Button({
  variant = "primary",
  size = "md",
  className = "",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 transition-all duration-75 disabled:opacity-40 disabled:pointer-events-none ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

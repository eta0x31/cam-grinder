"use client";

import type { ReactNode } from "react";

export interface TabDef {
  id: string;
  /** Accessible name / tooltip — not shown, the header only renders the icon. */
  label: string;
  icon: ReactNode;
  /** When true the tab cannot be selected (e.g. locked during grinding). */
  disabled?: boolean;
}

/**
 * Icon-only tab header. Each tab is a card showing just its icon; the active
 * one is highlighted. The tab body is rendered by the parent.
 */
export function TabBar({
  tabs,
  active,
  onSelect,
}: {
  tabs: TabDef[];
  active: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="flex gap-3" role="tablist">
      {tabs.map((t) => {
        const isActive = t.id === active;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            disabled={t.disabled}
            onClick={() => !t.disabled && onSelect(t.id)}
            aria-label={t.label}
            title={t.label}
            aria-selected={isActive}
            className={[
              "flex flex-1 items-center justify-center rounded-2xl border p-4 transition-colors",
              isActive
                ? "border-accent bg-surface-2 text-accent"
                : "border-border bg-surface text-muted hover:border-accent",
              t.disabled ? "pointer-events-none opacity-40" : "",
            ].join(" ")}
          >
            {t.icon}
          </button>
        );
      })}
    </div>
  );
}

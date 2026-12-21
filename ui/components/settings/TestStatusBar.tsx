"use client";

import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";

/**
 * Status line at the top of the speed / acceleration test pages: what the
 * operator has to do (or that the test is running, pulsing green), optional
 * extra info, and the live state of the pendant Enable button.
 */
export function TestStatusBar({
  running,
  text,
  enableHeld,
  children,
}: {
  running: boolean;
  text: string;
  enableHeld: boolean;
  /** Extra info, right-aligned before the Enable chip. */
  children?: ReactNode;
}) {
  return (
    <div
      className={`flex shrink-0 items-center gap-4 rounded-xl border px-4 py-2 ${
        running
          ? "motor-test-pulse border-ok bg-ok/15 text-ok"
          : "border-border bg-surface text-muted"
      }`}
    >
      <span className="flex min-w-0 items-center gap-2 text-base font-semibold">
        {running && <Icon name="play" />}
        <span className="truncate">{text}</span>
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-4 text-sm">
        {children}
      </span>
      <span
        className={`flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-sm font-bold ${
          enableHeld ? "border-ok bg-ok text-bg" : "border-border text-muted"
        }`}
      >
        <span
          className={`h-2.5 w-2.5 rounded-full ${enableHeld ? "bg-bg" : "bg-border"}`}
        />
        ENABLE
      </span>
    </div>
  );
}

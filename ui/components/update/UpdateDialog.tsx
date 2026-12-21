"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useMpgCapture } from "@/lib/useMpg";
import type { UseUpdate } from "@/lib/useUpdate";

interface UpdateDialogProps {
  update: UseUpdate;
  /** The machine is moving: an update must not start now. */
  machineBusy: boolean;
}

/** Progress lines become headings in the log; other markers are hidden. */
function formatLog(raw: string): string {
  return raw
    .split("\n")
    .flatMap((line) => {
      if (!line.startsWith("::")) return [line];
      const m = line.match(/^::progress \d+ (.*)$/);
      return m ? [`── ${m[1]} ──`] : [];
    })
    .join("\n");
}

/**
 * Software update dialog: offer (release notes, Install / Later), then a
 * progress bar with the live installer log, then the result. While the update
 * runs it cannot be closed; the app server restarts near the end and the page
 * reloads into the new version.
 */
export function UpdateDialog({ update, machineBusy }: UpdateDialogProps) {
  const { phase, info, job, log } = update;
  const logRef = useRef<HTMLPreElement>(null);
  const stickToBottom = useRef(true);
  // The handwheel must not move the machine behind the dialog.
  useMpgCapture(phase !== "closed", () => {});

  useEffect(() => {
    const el = logRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [log]);

  if (phase === "closed") return null;

  const latest = info?.latest;
  const target = job?.version ?? latest?.version ?? "";
  const progress = phase === "done" ? 100 : (job?.progress ?? 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6">
      <div className="flex max-h-full w-full max-w-[52rem] flex-col gap-4 rounded-3xl border border-border bg-surface p-6 shadow-2xl">
        {phase === "offer" && (
          <>
            <div>
              <h2 className="flex items-center gap-3 text-2xl font-bold">
                <Icon name="download" className="text-accent" />
                Update available
              </h2>
              <p className="mt-1 text-lg text-muted">
                <span className="font-semibold text-accent">{latest?.name}</span>
                {latest?.name !== latest?.version && ` (${latest?.version})`} — installed:{" "}
                {info?.current}
              </p>
            </div>
            {latest?.notes ? (
              <pre
                className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-bg p-4 font-sans text-sm leading-relaxed text-text"
              >
                {latest.notes}
              </pre>
            ) : null}
            <p className="text-base text-muted">
              The update installs the app and all system settings (kiosk, boot
              screen, GPIO interfaces). It takes a few minutes; the machine
              cannot be used meanwhile. Machine settings are kept.
            </p>
            {machineBusy && (
              <p className="rounded-xl border border-warning/50 bg-warning/10 p-3 text-base text-warning">
                Stop the machine before updating.
              </p>
            )}
            {update.startError && (
              <p className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-base text-danger">
                {update.startError}
              </p>
            )}
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={update.close}>
                Later
              </Button>
              <Button icon="download" onClick={update.start} disabled={machineBusy}>
                Install update
              </Button>
            </div>
          </>
        )}

        {phase !== "offer" && (
          <>
            <div className="flex items-baseline gap-4">
              <h2 className="mr-auto flex items-center gap-3 text-2xl font-bold">
                {phase === "progress" && (
                  <>
                    <Icon name="spinner" className="text-accent" />
                    {`Updating${target ? ` to ${target}` : ""}…`}
                  </>
                )}
                {phase === "done" && (
                  <>
                    <Icon name="check" className="text-ok" />
                    {`Updated${target ? ` to ${target}` : ""}`}
                  </>
                )}
                {phase === "failed" && (
                  <>
                    <Icon name="close" className="text-danger" />
                    Update failed
                  </>
                )}
              </h2>
              <span className="font-mono text-2xl font-bold tabular-nums">{progress}%</span>
            </div>

            <div
              className="h-5 w-full overflow-hidden rounded-full border border-border bg-bg"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <div
                className={`h-full rounded-full transition-[width] duration-500 ${
                  phase === "failed" ? "bg-danger" : phase === "done" ? "bg-ok" : "bg-accent"
                }`}
                style={{ width: `${Math.max(progress, 2)}%` }}
              />
            </div>
            <p className="text-lg text-muted">
              {phase === "progress" &&
                (update.waitingForServer
                  ? "Restarting the app …"
                  : job?.step || "Starting …")}
              {phase === "done" &&
                (job?.rebootRequired
                  ? "Boot settings were changed — restart the machine to apply them."
                  : "Loading the new version …")}
              {phase === "failed" &&
                `${job?.error ?? "Unknown error"} The installed version keeps running.`}
            </p>

            <pre
              ref={logRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              }}
              className="h-[16rem] overflow-y-auto whitespace-pre-wrap break-all rounded-xl border border-border bg-black p-3 font-mono text-xs leading-snug text-muted"
            >
              {formatLog(log) || "Waiting for the installer …"}
            </pre>

            {update.rebootError && (
              <p className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-base text-danger">
                {update.rebootError}
              </p>
            )}
            {phase !== "progress" && (
              <div className="flex justify-end gap-3">
                {phase === "done" && job?.rebootRequired ? (
                  <>
                    <Button variant="secondary" onClick={update.close}>
                      Later
                    </Button>
                    <Button onClick={update.reboot}>Restart now</Button>
                  </>
                ) : (
                  <Button variant={phase === "failed" ? "secondary" : "primary"} onClick={update.close}>
                    {phase === "done" ? "Reload now" : "Close"}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

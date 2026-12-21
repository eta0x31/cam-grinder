"use client";

import { Button } from "@/components/ui/Button";
import type { UseUpdate } from "@/lib/useUpdate";

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

/** Settings > Software: installed / latest version, check now, install. */
export function SoftwareSettings({ update }: { update: UseUpdate }) {
  const { info, checking } = update;

  const rows: [string, React.ReactNode][] = [
    ["Installed version", <span key="c" className="font-mono">{info?.current ?? "…"}</span>],
    [
      "Latest release",
      info?.latest ? (
        <span key="l">
          <span className="font-mono">{info.latest.version}</span>
          <span className="text-muted"> · {formatDate(info.latest.publishedAt)}</span>
        </span>
      ) : (
        <span key="l" className="text-muted">
          {info?.online === false ? "not reachable" : "none published"}
        </span>
      ),
    ],
    ["Last check", <span key="t">{formatDate(info?.checkedAt)}</span>],
    ["Source", <span key="r" className="font-mono">github.com/{info?.repo ?? "…"}</span>],
  ];

  let status: { text: string; tone: string };
  if (!info) status = { text: "Checking …", tone: "text-muted" };
  else if (!info.online) status = { text: `Offline — ${info.error ?? "GitHub not reachable"}`, tone: "text-warning" };
  else if (info.available) status = { text: `Version ${info.latest?.version} is available.`, tone: "text-accent" };
  else if (info.current === "dev") status = { text: "Development build — not updated automatically.", tone: "text-muted" };
  else status = { text: "The software is up to date.", tone: "text-ok" };

  return (
    <div className="mx-auto flex max-w-[48rem] flex-col gap-5">
      <section className="rounded-2xl border border-border bg-surface p-5">
        <dl className="grid grid-cols-[auto_1fr] gap-x-8 gap-y-3 text-lg">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <p className={`mt-4 text-lg font-semibold ${status.tone}`}>{status.text}</p>
        {info && !info.supported && (
          <p className="mt-2 text-base text-muted">
            This installation cannot update itself (it was not installed with
            install.sh).
          </p>
        )}
      </section>
      <div className="flex gap-4">
        <Button
          variant="secondary"
          icon={checking ? "spinner" : "refresh"}
          onClick={update.check}
          disabled={checking}
        >
          {checking ? "Checking…" : "Check for updates"}
        </Button>
        <Button
          className="ml-auto"
          icon="download"
          onClick={update.openOffer}
          disabled={!info?.available || !info.supported}
        >
          Install update
        </Button>
      </div>
    </div>
  );
}

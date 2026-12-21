"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Numpad } from "@/components/ui/Numpad";
import { SwipeToUnlock } from "@/components/ui/SwipeToUnlock";
import { TextKeyboard } from "@/components/ui/TextKeyboard";
import {
  checkParam,
  diffParams,
  displayValue,
  getParam,
  PARAM_SECTIONS,
  type ParamDef,
  setParam,
  validateParams,
} from "@/lib/machine/params";
import type { MachineConfig } from "@/lib/types";
import {
  type ConfigVersion,
  fetchHistory,
  fetchVersion,
  type SaveInfo,
} from "@/lib/useConfig";

interface MachineSettingsProps {
  config: MachineConfig | null;
  onSave: (config: MachineConfig, info?: SaveInfo) => Promise<MachineConfig>;
  onRestore: (id: string) => Promise<MachineConfig>;
}

type Mode = "view" | "unlock" | "edit";

/**
 * Machine parameters (Settings > Machine).
 *
 * Every parameter of the registry (lib/machine/params.ts) is shown in one
 * table per topic. The page opens READ-ONLY; "Edit" asks for a deliberate
 * slide-to-unlock, then values are changed on a draft (numpad / toggle) and
 * written together with "Save", optionally with a comment. Every save is a new
 * version in the history, from which older versions can be restored.
 */
export function MachineSettings({ config, onSave, onRestore }: MachineSettingsProps) {
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState<MachineConfig | null>(null);
  const [editing, setEditing] = useState<ParamDef | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const changes = useMemo(
    () => (config && draft ? diffParams(config, draft) : []),
    [config, draft],
  );
  const problems = useMemo(() => (draft ? validateParams(draft) : []), [draft]);

  if (!config) {
    return <p className="text-muted">Machine config not loaded.</p>;
  }

  const shown = mode === "edit" && draft ? draft : config;
  const editable = mode === "edit";

  const startEdit = () => {
    setDraft(config);
    setMessage(null);
    setMode("edit");
  };
  const discard = () => {
    setDraft(null);
    setMode("view");
  };

  const onCell = (p: ParamDef) => {
    if (!editable || !draft) return;
    if (p.kind === "bool") {
      setDraft(setParam(draft, p, getParam(draft, p) ? 0 : 1));
      return;
    }
    setEditError(null);
    setEditing(p);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* --- Toolbar --- */}
      <div className="sticky -top-4 z-10 -mx-4 -mt-4 flex items-center gap-3 border-b border-border bg-bg px-4 py-3">
        <div className="mr-auto flex min-w-0 items-center gap-4">
          <span
            className={[
              "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 py-1.5 text-base font-semibold",
              editable
                ? "border-warning bg-warning/15 text-warning"
                : "border-border bg-surface text-muted",
            ].join(" ")}
          >
            <Icon name={editable ? "unlock" : "lock"} />
            {editable ? "Editing" : "Read-only"}
          </span>
          {editable && (
            <span className="truncate text-base text-muted">
              {changes.length === 0
                ? "Tap a value to change it"
                : `${changes.length} unsaved change${changes.length === 1 ? "" : "s"}`}
            </span>
          )}
          {!editable && message && (
            <span
              className={`flex min-w-0 items-center gap-2 text-base ${message.ok ? "text-ok" : "text-danger"}`}
            >
              <Icon name={message.ok ? "check" : "warning"} />
              <span className="truncate">{message.text}</span>
            </span>
          )}
        </div>
        {editable ? (
          <>
            <Button variant="secondary" icon="close" onClick={discard}>
              Discard
            </Button>
            <Button
              icon="save"
              disabled={changes.length === 0 || problems.length > 0}
              onClick={() => setSaveOpen(true)}
            >
              Save…
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" icon="history" onClick={() => setHistoryOpen(true)}>
              History
            </Button>
            <Button icon="edit" onClick={() => setMode("unlock")}>
              Edit
            </Button>
          </>
        )}
      </div>

      {editable && problems.length > 0 && (
        <div className="flex flex-col gap-1 rounded-2xl border-2 border-danger bg-danger/10 px-5 py-3 text-base text-danger">
          {problems.map((p) => (
            <p key={p} className="flex items-baseline gap-2">
              <Icon name="warning" className="h-[1em] w-[1em] translate-y-[0.1em]" />
              {p}
            </p>
          ))}
        </div>
      )}

      {/* --- Parameter tables (two balanced columns) --- */}
      <div className="columns-1 gap-4 xl:columns-2">
        {PARAM_SECTIONS.map((s) => (
          <section
            key={s.id}
            className="mb-4 break-inside-avoid rounded-2xl border border-border bg-surface"
          >
            <header className="flex flex-col gap-1 border-b border-border px-5 py-4">
              <h3 className="text-lg font-semibold">{s.title}</h3>
              {s.description && (
                <p className="text-sm leading-snug text-muted">{s.description}</p>
              )}
            </header>
            {/* Value and unit columns size to their content (whitespace-nowrap,
                w-px), so the label column gets all the remaining width. */}
            <table className="w-full border-collapse">
              <tbody>
                {s.params.map((p) => (
                  <ParamRow
                    key={p.key ?? p.label}
                    param={p}
                    config={shown}
                    original={config}
                    editable={editable}
                    onClick={() => onCell(p)}
                  />
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>

      {/* --- Overlays --- */}
      {mode === "unlock" && (
        <UnlockDialog onCancel={() => setMode("view")} onUnlock={startEdit} />
      )}

      {editing && draft && (
        <Numpad
          title={editing.label}
          unit={editing.unit}
          initialValue={getParam(draft, editing)}
          allowDecimal={editing.kind === "number"}
          onCancel={() => setEditing(null)}
          onConfirm={(v) => {
            const err = checkParam(editing, v);
            if (err) {
              setEditError(err);
              return;
            }
            setDraft(setParam(draft, editing, v));
            setEditing(null);
          }}
        >
          <div className="flex flex-col gap-1 text-sm leading-snug">
            {editing.hint && <span className="text-muted">{editing.hint}</span>}
            <span className="text-muted">
              Range: {rangeText(editing)} · current{" "}
              {displayValue(editing, getParam(config, editing))}
              {editing.unit ? ` ${editing.unit}` : ""}
            </span>
            {editError && (
              <span className="flex items-baseline gap-2 font-semibold text-danger">
                <Icon name="warning" className="h-[1em] w-[1em] translate-y-[0.1em]" />
                {editError}
              </span>
            )}
          </div>
        </Numpad>
      )}

      {saveOpen && draft && (
        <SaveDialog
          changes={changes}
          onCancel={() => setSaveOpen(false)}
          onSave={async (comment) => {
            await onSave(draft, { comment, source: "ui" });
            setSaveOpen(false);
            setDraft(null);
            setMode("view");
            setMessage({ ok: true, text: "Saved as a new version" });
          }}
        />
      )}

      {historyOpen && (
        <HistoryDialog
          current={config}
          onClose={() => setHistoryOpen(false)}
          onRestore={async (id) => {
            await onRestore(id);
            setHistoryOpen(false);
            setMessage({ ok: true, text: "Version restored (saved as a new version)" });
          }}
        />
      )}
    </div>
  );
}

// --- Table row -----------------------------------------------------------------

function ParamRow({
  param: p,
  config,
  original,
  editable,
  onClick,
}: {
  param: ParamDef;
  config: MachineConfig;
  original: MachineConfig;
  editable: boolean;
  onClick: () => void;
}) {
  const v = getParam(config, p);
  const was = getParam(original, p);
  const changed = editable && v !== was;
  const note = p.note?.(config);
  const isBool = p.kind === "bool";
  const unit = isBool ? "" : (p.unit ?? "");

  return (
    <tr className="border-b border-border/60 last:border-b-0">
      <td className="py-3 pr-4 pl-5 align-middle">
        <p className="text-base leading-snug">{p.label}</p>
        {(p.hint || !p.key) && (
          <p className="mt-0.5 text-xs leading-snug text-muted">
            {!p.key && (
              <span className="mr-2 inline-block rounded-md bg-surface-2 px-2 text-[0.6rem] leading-relaxed font-semibold tracking-wide uppercase">
                derived
              </span>
            )}
            {p.hint}
          </p>
        )}
        {note && <p className="mt-0.5 font-mono text-xs leading-snug text-accent/80">→ {note}</p>}
      </td>
      <td className="w-px py-2 align-middle whitespace-nowrap">
        <button
          type="button"
          disabled={!editable}
          onClick={onClick}
          className={[
            "flex min-h-12 w-full min-w-[5rem] flex-col items-end justify-center rounded-xl px-3 transition-colors",
            editable
              ? changed
                ? "border-2 border-accent bg-accent/10"
                : "border border-border bg-bg hover:border-accent active:bg-surface-2"
              : "border border-transparent",
          ].join(" ")}
        >
          <span
            className={[
              "leading-tight tabular-nums",
              isBool ? "text-base font-semibold" : "font-mono text-lg",
              changed ? "text-accent" : "",
            ].join(" ")}
          >
            {displayValue(p, v)}
          </span>
          {changed && (
            <span className="text-[0.6rem] leading-tight text-muted">
              was {displayValue(p, was)}
            </span>
          )}
        </button>
      </td>
      <td className="w-px min-w-[3.5rem] py-2 pr-5 pl-2 align-middle text-sm whitespace-nowrap text-muted">
        {unit}
      </td>
    </tr>
  );
}

function rangeText(p: ParamDef): string {
  const lo = p.min != null ? `${p.minExclusive ? ">" : "≥"} ${p.min}` : null;
  const hi = p.max != null ? `≤ ${p.max}` : null;
  if (lo && hi) return `${lo} and ${hi}`;
  return lo ?? hi ?? "any";
}

function ErrorLine({ text }: { text: string }) {
  return (
    <p className="flex items-baseline gap-2 text-base text-danger">
      <Icon name="warning" className="h-[1em] w-[1em] translate-y-[0.1em]" />
      {text}
    </p>
  );
}

// --- Dialogs -------------------------------------------------------------------

function Modal({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-6">
      <div
        className={`flex max-h-full w-full flex-col gap-5 rounded-3xl border border-border bg-surface p-6 shadow-2xl ${
          wide ? "max-w-[56rem]" : "max-w-[44rem]"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

function UnlockDialog({ onCancel, onUnlock }: { onCancel: () => void; onUnlock: () => void }) {
  return (
    <Modal>
      <div className="flex items-start gap-5">
        <Icon name="warning" className="h-16 w-16 text-warning" strokeWidth={1.5} />
        <div className="flex flex-col gap-2">
          <h2 className="text-2xl font-bold text-warning">Edit machine parameters</h2>
          <p className="text-base">
            These values define the machine geometry, the drives and every motion
            limit. Wrong values can crash the wheel into the cam or overload the
            drives.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-6 text-sm text-muted">
            <li>Changes are collected and only written when you press Save.</li>
            <li>Every save is kept as a version and can be restored from History.</li>
            <li>Changing the home position or the drives requires homing X again.</li>
          </ul>
        </div>
      </div>
      <SwipeToUnlock label="slide to edit" onUnlock={onUnlock} />
      <Button variant="ghost" className="w-full" onClick={onCancel}>
        Cancel
      </Button>
    </Modal>
  );
}

type Change = ReturnType<typeof diffParams>[number];

function ChangeList({ changes, fromLabel, toLabel }: { changes: Change[]; fromLabel: string; toLabel: string }) {
  if (changes.length === 0) {
    return <p className="text-base text-muted">No differences.</p>;
  }
  return (
    <div className="min-h-0 overflow-y-auto rounded-2xl border border-border bg-bg">
      <table className="w-full table-fixed border-collapse text-base">
        <colgroup>
          <col />
          <col className="w-[7rem]" />
          <col className="w-[7rem]" />
          <col className="w-[5rem]" />
        </colgroup>
        <thead>
          <tr className="text-xs tracking-wide text-muted uppercase">
            <th className="px-4 py-2 text-left font-semibold">Parameter</th>
            <th className="px-2 py-2 text-right font-semibold">{fromLabel}</th>
            <th className="px-2 py-2 text-right font-semibold">{toLabel}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {changes.map(({ param: p, from, to }) => (
            <tr key={p.key} className="border-t border-border/60">
              <td className="px-4 py-1.5 leading-tight">
                {p.label}
                {p.restart && (
                  <span className="ml-2 inline-flex items-center gap-1 text-xs whitespace-nowrap text-warning">
                    <Icon name="refresh" />
                    restarts {p.restart === "motiond" ? "step output" : "pendant helper"}
                  </span>
                )}
              </td>
              <td className="truncate px-2 py-1.5 text-right font-mono text-muted tabular-nums">
                {displayValue(p, from)}
              </td>
              <td className="truncate px-2 py-1.5 text-right font-mono text-accent tabular-nums">
                {displayValue(p, to)}
              </td>
              <td className="truncate px-2 py-1.5 text-sm text-muted">
                {p.kind === "bool" ? "" : p.unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SaveDialog({
  changes,
  onCancel,
  onSave,
}: {
  changes: Change[];
  onCancel: () => void;
  onSave: (comment: string) => Promise<void>;
}) {
  const [comment, setComment] = useState("");
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(comment.trim());
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal wide>
      <h2 className="text-2xl font-bold">
        Save {changes.length} change{changes.length === 1 ? "" : "s"}
      </h2>
      <ChangeList changes={changes} fromLabel="Saved" toLabel="New" />
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold tracking-wide text-muted uppercase">
          Comment (optional)
        </span>
        <button
          type="button"
          onClick={() => setTyping(true)}
          className="min-h-14 rounded-xl border border-border bg-bg px-4 py-2 text-left text-lg active:bg-surface-2"
        >
          {comment ? comment : <span className="text-muted">Tap to describe the change…</span>}
        </button>
      </div>
      {error && <ErrorLine text={error} />}
      <div className="grid grid-cols-2 gap-4">
        <Button variant="ghost" icon="arrowLeft" disabled={busy} onClick={onCancel}>
          Back
        </Button>
        <Button icon={busy ? "spinner" : "save"} disabled={busy} onClick={save}>
          {busy ? "Saving…" : "Save version"}
        </Button>
      </div>
      {typing && (
        <TextKeyboard
          title="Comment for this version"
          hint="e.g. what was changed and why"
          initialValue={comment}
          confirmLabel="Done"
          onCancel={() => setTyping(false)}
          onConfirm={(t) => {
            setComment(t);
            setTyping(false);
          }}
        />
      )}
    </Modal>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  ui: "Settings",
  restore: "Restore",
  "accel-test": "Accel test",
  initial: "Initial",
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function HistoryDialog({
  current,
  onClose,
  onRestore,
}: {
  current: MachineConfig;
  onClose: () => void;
  onRestore: (id: string) => Promise<void>;
}) {
  const [versions, setVersions] = useState<ConfigVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<MachineConfig | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchHistory()
      .then((v) => {
        if (cancelled) return;
        setVersions(v);
        const first = v.find((e) => !e.current) ?? v[0];
        if (first) setSelected(first.id);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    fetchVersion(selected)
      .then((c) => !cancelled && setPreview(c))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
      setPreview(null);
    };
  }, [selected]);

  const entry = versions?.find((v) => v.id === selected) ?? null;
  const diff = preview ? diffParams(current, preview) : [];

  const restore = async () => {
    if (!selected) return;
    setRestoring(true);
    try {
      await onRestore(selected);
    } catch (err) {
      setError((err as Error).message);
      setRestoring(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex bg-black/80 p-6">
      <div className="flex min-h-0 w-full flex-col gap-4 rounded-3xl border border-border bg-surface p-6 shadow-2xl">
        <div className="flex items-center gap-4">
          <h2 className="mr-auto flex items-center gap-3 text-2xl font-bold">
            <Icon name="history" />
            Saved versions
          </h2>
          <Button variant="secondary" size="sm" icon="close" onClick={onClose}>
            Close
          </Button>
        </div>
        {error && <ErrorLine text={error} />}
        {versions && versions.length === 0 && (
          <p className="text-lg text-muted">
            No saved versions yet — the first save creates the history.
          </p>
        )}
        {!versions && !error && <p className="text-lg text-muted">Loading…</p>}
        {versions && versions.length > 0 && (
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] gap-4">
            {/* Version list */}
            <div className="min-h-0 overflow-y-auto rounded-2xl border border-border bg-bg">
              {versions.map((v) => {
                const active = v.id === selected;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setSelected(v.id)}
                    className={[
                      "flex w-full flex-col gap-0.5 border-b border-border/60 px-4 py-2.5 text-left",
                      active ? "bg-accent/15" : "active:bg-surface-2",
                    ].join(" ")}
                  >
                    <span className="truncate font-mono text-base tabular-nums">
                      {formatTime(v.savedAt)}
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-muted">
                        {v.comment || <i>no comment</i>}
                      </span>
                      {v.current && (
                        <span className="shrink-0 rounded-full bg-ok/20 px-2 text-xs font-semibold text-ok">
                          ACTIVE
                        </span>
                      )}
                      <span className="shrink-0 rounded-full bg-surface-2 px-2 text-xs text-muted">
                        {SOURCE_LABEL[v.source] ?? v.source}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Details */}
            <div className="flex min-h-0 flex-col gap-3">
              {entry && (
                <>
                  <div>
                    <p className="font-mono text-lg">{formatTime(entry.savedAt)}</p>
                    <p className="text-base break-words">
                      {entry.comment || <i className="text-muted">no comment</i>}
                    </p>
                  </div>
                  <span className="text-xs font-semibold tracking-wide text-muted uppercase">
                    Differences to the active configuration
                  </span>
                  {preview ? (
                    <ChangeList changes={diff} fromLabel="Active" toLabel="Version" />
                  ) : (
                    <p className="text-muted">Loading…</p>
                  )}
                  <div className="mt-auto">
                    {entry.current || (preview && diff.length === 0) ? (
                      <p className="rounded-2xl border border-border px-5 py-4 text-center text-lg text-muted">
                        This version is identical to the active configuration.
                      </p>
                    ) : restoring ? (
                      <p className="px-5 py-4 text-center text-lg text-muted">Restoring…</p>
                    ) : (
                      <SwipeToUnlock
                        key={entry.id}
                        label="slide to restore this version"
                        onUnlock={restore}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

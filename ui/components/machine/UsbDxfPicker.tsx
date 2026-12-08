"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { UsbDxfFile } from "@/app/api/usb/route";

interface UsbDxfPickerProps {
  open: boolean;
  onClose: () => void;
  /** Called with the selected file's name and raw DXF text. */
  onPick: (name: string, text: string) => void;
}

/**
 * A folder location in the picker: `[drive, ...folders]`. The empty array is
 * the drive list (only shown when more than one stick is mounted).
 */
type Location = string[];

const LAST_DIR_KEY = "cam-grinder.usbPicker.lastDir";

/** Folder of the last picked file — survives remounts of the picker. */
let lastDirMemory: Location | null = null;

function loadLastDir(): Location | null {
  if (lastDirMemory) return lastDirMemory;
  try {
    const raw = localStorage.getItem(LAST_DIR_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed) && parsed.every((s) => typeof s === "string")) {
      lastDirMemory = parsed;
    }
  } catch {
    /* storage unavailable — fall back to the drive root */
  }
  return lastDirMemory;
}

function saveLastDir(loc: Location) {
  lastDirMemory = loc;
  try {
    localStorage.setItem(LAST_DIR_KEY, JSON.stringify(loc));
  } catch {
    /* ignore */
  }
}

/** Full folder location of a file. */
function fileLocation(file: UsbDxfFile): Location {
  return [file.drive, ...(file.dir ?? [])];
}

function startsWith(loc: Location, prefix: Location): boolean {
  return prefix.every((seg, i) => loc[i] === seg);
}

/**
 * Where the picker opens: the deepest still-existing part of the last used
 * folder, else the root (or directly the drive when only one is mounted).
 */
function initialLocation(files: UsbDxfFile[], drives: string[]): Location {
  const root: Location = drives.length === 1 ? [drives[0]] : [];
  const last = loadLastDir();
  if (!last) return root;
  const locs = files.map(fileLocation);
  for (let n = last.length; n > root.length; n--) {
    const candidate = last.slice(0, n);
    if (locs.some((l) => startsWith(l, candidate))) return candidate;
  }
  return root;
}

/**
 * Touch-friendly DXF file picker. Instead of a native file dialog (which does
 * not work in the Wayland kiosk), it lists the .dxf files found on an inserted
 * USB stick via /api/usb and reads the chosen one via /api/usb/file. The
 * stick's folder structure can be browsed; the picker reopens in the folder
 * of the previously picked file.
 */
export function UsbDxfPicker({ open, onClose, onPick }: UsbDxfPickerProps) {
  const [files, setFiles] = useState<UsbDxfFile[]>([]);
  const [drives, setDrives] = useState<string[]>([]);
  const [location, setLocation] = useState<Location>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/usb", { cache: "no-store" });
      const data = await res.json();
      const nextFiles: UsbDxfFile[] = data.files ?? [];
      // Only drives that actually hold DXF files are worth browsing.
      const nextDrives = [...new Set(nextFiles.map((f) => f.drive))].sort(
        (a, b) => a.localeCompare(b),
      );
      setFiles(nextFiles);
      setDrives(nextDrives);
      setLocation(initialLocation(nextFiles, nextDrives));
    } catch {
      setError("Could not read USB media.");
      setFiles([]);
      setDrives([]);
      setLocation([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // Re-scan every time the dialog is opened.
  useEffect(() => {
    // Scanning the stick is an external sync; the loading flag set up front is
    // intentional so stale results are never shown.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) refresh();
  }, [open, refresh]);

  /** Lowest location the user can navigate up to. */
  const rootDepth = drives.length === 1 ? 1 : 0;

  const { folders, folderFiles } = useMemo(() => {
    const counts = new Map<string, number>();
    const here: UsbDxfFile[] = [];
    for (const file of files) {
      const loc = fileLocation(file);
      if (!startsWith(loc, location)) continue;
      if (loc.length === location.length) {
        here.push(file);
      } else {
        const name = loc[location.length];
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return {
      folders: [...counts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true }),
        ),
      folderFiles: here.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }),
      ),
    };
  }, [files, location]);

  const pick = async (file: UsbDxfFile) => {
    setBusyPath(file.path);
    setError(null);
    try {
      const res = await fetch(
        `/api/usb/file?path=${encodeURIComponent(file.path)}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error();
      const text = await res.text();
      saveLastDir(fileLocation(file));
      onPick(file.name, text);
      onClose();
    } catch {
      setError(`Could not read ${file.name}.`);
    } finally {
      setBusyPath(null);
    }
  };

  if (!open) return null;

  const canGoUp = location.length > rootDepth;
  const crumbs = location.slice(rootDepth);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <UsbIcon className="h-7 w-7 text-accent" />
          <h2 className="text-xl font-semibold">Load DXF from USB</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="ml-auto flex h-11 w-11 items-center justify-center rounded-xl border border-border text-2xl text-muted active:bg-surface-2"
          >
            ×
          </button>
        </header>

        {!loading && !error && files.length > 0 && (
          <nav
            aria-label="Folder path"
            className="flex items-center gap-1 overflow-x-auto border-b border-border px-4 py-2 font-mono text-sm whitespace-nowrap"
          >
            <button
              onClick={() => setLocation(location.slice(0, rootDepth))}
              disabled={busyPath != null}
              className="rounded-lg px-3 py-2 text-accent active:bg-surface-2"
            >
              {rootDepth === 1 ? drives[0] : "USB"}
            </button>
            {crumbs.map((seg, i) => {
              const target = location.slice(0, rootDepth + i + 1);
              const isLast = i === crumbs.length - 1;
              return (
                <span key={`${i}:${seg}`} className="flex items-center gap-1">
                  <span className="text-muted">/</span>
                  <button
                    onClick={() => setLocation(target)}
                    disabled={busyPath != null || isLast}
                    className={`rounded-lg px-3 py-2 ${isLast ? "text-text" : "text-accent active:bg-surface-2"}`}
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
          </nav>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {loading && (
            <p className="p-6 text-center text-muted">Scanning USB media…</p>
          )}

          {!loading && error && (
            <p className="p-6 text-center text-danger">{error}</p>
          )}

          {!loading && !error && files.length === 0 && (
            <div className="flex flex-col items-center gap-3 p-10 text-center text-muted">
              <UsbIcon className="h-12 w-12 opacity-50" />
              <p>
                No DXF files found.
                <br />
                Insert a USB stick containing .dxf files and tap Refresh.
              </p>
            </div>
          )}

          {!loading && !error && files.length > 0 && (
            <ul className="flex flex-col gap-2">
              {canGoUp && (
                <li>
                  <button
                    onClick={() => setLocation(location.slice(0, -1))}
                    disabled={busyPath != null}
                    className="flex w-full items-center gap-4 rounded-xl border border-border bg-surface px-4 py-4 text-left transition-colors active:bg-surface-2 disabled:opacity-50"
                  >
                    <UpIcon className="h-8 w-8 shrink-0 text-muted" />
                    <span className="text-lg text-muted">Up one level</span>
                  </button>
                </li>
              )}
              {folders.map((folder) => (
                <li key={`dir:${folder.name}`}>
                  <button
                    onClick={() => setLocation([...location, folder.name])}
                    disabled={busyPath != null}
                    className="flex w-full items-center gap-4 rounded-xl border border-border bg-surface-2 px-4 py-4 text-left transition-colors active:bg-surface disabled:opacity-50"
                  >
                    {location.length === 0 ? (
                      <UsbIcon className="h-8 w-8 shrink-0 text-accent" />
                    ) : (
                      <FolderIcon className="h-8 w-8 shrink-0 text-accent" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-lg text-text">
                        {folder.name}
                      </span>
                      <span className="block font-mono text-xs text-muted">
                        {folder.count} DXF {folder.count === 1 ? "file" : "files"}
                      </span>
                    </span>
                    <span className="text-2xl text-muted" aria-hidden>
                      ›
                    </span>
                  </button>
                </li>
              ))}
              {folderFiles.map((file) => (
                <li key={file.path}>
                  <button
                    onClick={() => pick(file)}
                    disabled={busyPath != null}
                    className="flex w-full items-center gap-4 rounded-xl border border-border bg-surface-2 px-4 py-4 text-left transition-colors active:bg-surface disabled:opacity-50"
                  >
                    <FileIcon className="h-8 w-8 shrink-0 text-accent" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-lg text-text">
                        {file.name}
                      </span>
                      <span className="block font-mono text-xs text-muted">
                        {file.sizeKb} KB
                      </span>
                    </span>
                    {busyPath === file.path && (
                      <span className="text-sm text-muted">Loading…</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="flex gap-3 border-t border-border p-4">
          <Button variant="secondary" className="flex-1" onClick={refresh}>
            Refresh
          </Button>
          <Button variant="ghost" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
        </footer>
      </div>
    </div>
  );
}

function UsbIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path
        d="M12 2v14m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM12 2l2.5 3.5M12 2 9.5 5.5M12 9l3-1.5V5m-3 6-3-2V6.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FileIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path
        d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M14 3v5h5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FolderIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path
        d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function UpIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path
        d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

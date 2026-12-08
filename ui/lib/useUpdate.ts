"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { UpdateInfo, UpdateJob, UpdateStatus } from "@/lib/updateTypes";

/** What the update dialog shows. */
export type UpdatePhase = "closed" | "offer" | "progress" | "done" | "failed";

export interface UseUpdate {
  info: UpdateInfo | null;
  checking: boolean;
  /** Ask GitHub now. */
  check: () => Promise<void>;
  phase: UpdatePhase;
  /** Open the offer dialog (Settings > Software). */
  openOffer: () => void;
  /** Close the dialog (not while an update runs). */
  close: () => void;
  job: UpdateJob | null;
  log: string;
  /** The app server is restarting (status requests fail for a moment). */
  waitingForServer: boolean;
  start: () => Promise<void>;
  startError: string | null;
  reboot: () => Promise<void>;
  rebootError: string | null;
}

/** Retry the start-up check this often while there is no internet. */
const OFFLINE_RETRY_MS = 60_000;
/** Look for a new server version (installed via SSH) this often. */
const VERSION_POLL_MS = 30_000;
const STATUS_POLL_MS = 1000;
const LOG_MAX_CHARS = 400_000;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `${url}: ${res.status}`);
  return body as T;
}

/**
 * Software updates. On start-up (and again every minute until the machine is
 * online) the latest GitHub release is checked; a newer one opens the offer
 * dialog. Starting it shows progress + live log until the new version runs,
 * then the page reloads into it.
 *
 * Independently, the page reloads itself whenever the server reports a
 * different version than the one it was loaded from (e.g. installed via SSH).
 */
export function useUpdate(): UseUpdate {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [phase, setPhase] = useState<UpdatePhase>("closed");
  const [job, setJob] = useState<UpdateJob | null>(null);
  const [log, setLog] = useState("");
  const [waitingForServer, setWaitingForServer] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [rebootError, setRebootError] = useState<string | null>(null);

  const phaseRef = useRef<UpdatePhase>("closed");
  const setPhaseBoth = useCallback((p: UpdatePhase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);
  /** Version the page was loaded from. */
  const loadedVersion = useRef<string | null>(null);
  const offset = useRef(0);
  const dismissed = useRef<string | null>(null);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const i = await getJson<UpdateInfo>("/api/update?check=1");
      setInfo(i);
      loadedVersion.current ??= i.current;
      return i;
    } catch {
      return null;
    } finally {
      setChecking(false);
    }
  }, []);

  // Start-up check; retried until GitHub could be reached once.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const run = async () => {
      const i = await check();
      if (cancelled) return;
      if (i?.online) {
        if (
          i.available &&
          i.supported &&
          i.latest &&
          dismissed.current !== i.latest.version &&
          phaseRef.current === "closed"
        ) {
          setPhaseBoth("offer");
        }
      } else {
        timer = setTimeout(run, OFFLINE_RETRY_MS);
      }
    };
    void run();
    // An update already running (page reloaded mid-update): show it.
    void getJson<UpdateStatus>("/api/update/status")
      .then((s) => {
        if (!cancelled && s.job.state === "running") setPhaseBoth("progress");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [check, setPhaseBoth]);

  // Reload into a new version that was installed behind our back.
  useEffect(() => {
    const id = setInterval(async () => {
      if (phaseRef.current === "progress" || phaseRef.current === "done") return;
      try {
        const { current } = await getJson<{ current: string }>("/api/version");
        if (loadedVersion.current == null) loadedVersion.current = current;
        else if (current !== loadedVersion.current) window.location.reload();
      } catch {
        /* server restarting */
      }
    }, VERSION_POLL_MS);
    return () => clearInterval(id);
  }, []);

  // Poll progress + log while the update runs.
  useEffect(() => {
    if (phase !== "progress") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const s = await getJson<UpdateStatus>(`/api/update/status?offset=${offset.current}`);
        if (cancelled) return;
        setWaitingForServer(false);
        offset.current = s.offset;
        if (s.reset || s.text) {
          setLog((prev) => {
            const next = (s.reset ? "" : prev) + s.text;
            return next.length > LOG_MAX_CHARS ? next.slice(-LOG_MAX_CHARS) : next;
          });
        }
        setJob(s.job);
        if (s.job.state === "done") {
          setPhaseBoth("done");
          return;
        }
        if (s.job.state === "failed") {
          setPhaseBoth("failed");
          return;
        }
      } catch {
        // The updater restarts this server near the end.
        if (!cancelled) setWaitingForServer(true);
      }
      if (!cancelled) timer = setTimeout(poll, STATUS_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phase, setPhaseBoth]);

  // Done: load the new version (unless a reboot is pending — then the user
  // chooses). The server may still be restarting, so wait until it answers.
  useEffect(() => {
    if (phase !== "done" || job?.rebootRequired) return;
    const id = setTimeout(() => window.location.reload(), 4000);
    return () => clearTimeout(id);
  }, [phase, job?.rebootRequired]);

  const start = useCallback(async () => {
    setStartError(null);
    try {
      await getJson("/api/update", { method: "POST" });
      offset.current = 0;
      setLog("");
      setJob(null);
      setPhaseBoth("progress");
    } catch (err) {
      setStartError((err as Error).message);
    }
  }, [setPhaseBoth]);

  const reboot = useCallback(async () => {
    setRebootError(null);
    try {
      await getJson("/api/system/reboot", { method: "POST" });
    } catch (err) {
      setRebootError((err as Error).message);
    }
  }, []);

  const openOffer = useCallback(() => {
    setStartError(null);
    setPhaseBoth("offer");
  }, [setPhaseBoth]);

  const close = useCallback(() => {
    if (phaseRef.current === "progress") return;
    if (phaseRef.current === "offer" && info?.latest) dismissed.current = info.latest.version;
    if (phaseRef.current === "done") {
      window.location.reload();
      return;
    }
    setPhaseBoth("closed");
  }, [info, setPhaseBoth]);

  return {
    info,
    checking,
    check: async () => {
      await check();
    },
    phase,
    openOffer,
    close,
    job,
    log,
    waitingForServer,
    start,
    startError,
    reboot,
    rebootError,
  };
}

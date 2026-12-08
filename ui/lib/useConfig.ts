"use client";

import { useCallback, useEffect, useState } from "react";
import type { MachineConfig } from "@/lib/types";

interface ConfigState {
  config: MachineConfig | null;
  error: string | null;
  loading: boolean;
}

export interface UseConfig extends ConfigState {
  /**
   * Persist a new configuration to config.yaml. Resolves with the saved
   * (server-validated) config, which also becomes the live config; rejects
   * with the server's error message.
   */
  save: (config: MachineConfig, info?: SaveInfo) => Promise<MachineConfig>;
  /** Restore a saved version (stored as a new version); becomes the live config. */
  restore: (id: string, comment?: string) => Promise<MachineConfig>;
}

export interface SaveInfo {
  /** Free-text note stored with the version. */
  comment?: string;
  /** What produced the change ("ui", "accel-test", …). */
  source?: string;
}

/** One saved config version (see `/api/config/history`). */
export interface ConfigVersion {
  id: string;
  savedAt: string;
  comment: string;
  source: string;
  /** Identical to the active config. */
  current: boolean;
}

export async function fetchHistory(): Promise<ConfigVersion[]> {
  const res = await fetch("/api/config/history", { cache: "no-store" });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? "Failed to load the history");
  return body as ConfigVersion[];
}

export async function fetchVersion(id: string): Promise<MachineConfig> {
  const res = await fetch(`/api/config/history?id=${encodeURIComponent(id)}`, {
    cache: "no-store",
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? "Failed to load the version");
  return body.config as MachineConfig;
}

/** Load (and save) the machine configuration via the `/api/config` route. */
export function useConfig(): UseConfig {
  const [state, setState] = useState<ConfigState>({
    config: null,
    error: null,
    loading: true,
  });

  useEffect(() => {
    let cancelled = false;
    fetch("/api/config")
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load config");
        return body as MachineConfig;
      })
      .then((config) => {
        if (!cancelled) setState({ config, error: null, loading: false });
      })
      .catch((err: Error) => {
        if (!cancelled)
          setState({ config: null, error: err.message, loading: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(async (config: MachineConfig, info?: SaveInfo) => {
    const res = await fetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config, ...info }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Failed to save config");
    const saved = body as MachineConfig;
    setState({ config: saved, error: null, loading: false });
    return saved;
  }, []);

  const restore = useCallback(async (id: string, comment?: string) => {
    const res = await fetch("/api/config/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, comment }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "Failed to restore");
    const restored = body as MachineConfig;
    setState({ config: restored, error: null, loading: false });
    return restored;
  }, []);

  return { ...state, save, restore };
}

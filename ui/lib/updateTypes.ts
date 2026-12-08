/** Shared between the update API (lib/server/update.ts) and the UI (lib/useUpdate.ts). */

export interface ReleaseInfo {
  version: string;
  name: string;
  notes: string;
  publishedAt: string | null;
  url: string;
}

export interface UpdateInfo {
  /** Installed version ("dev" for a source checkout). */
  current: string;
  /** Newest GitHub release, null when there is none or the check failed. */
  latest: ReleaseInfo | null;
  /** `latest` is newer than `current`. */
  available: boolean;
  /** The last check reached GitHub. */
  online: boolean;
  checkedAt: string | null;
  error: string | null;
  /** This installation can update itself (the updater unit is installed). */
  supported: boolean;
  repo: string;
}

export type JobState = "idle" | "running" | "done" | "failed";

export interface UpdateJob {
  state: JobState;
  /** 0–100. */
  progress: number;
  /** Current step ("Building the app", …). */
  step: string;
  /** Version reported by `::done`. */
  version: string | null;
  error: string | null;
  /** Boot files changed: the update takes full effect after a reboot. */
  rebootRequired: boolean;
}

export interface UpdateStatus {
  job: UpdateJob;
  /** Log text from the requested offset on. */
  text: string;
  /** Offset for the next request. */
  offset: number;
  /** The log was restarted (new run): drop what was shown before. */
  reset: boolean;
}

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { DATA_DIR, RELEASE_DIR } from "@/lib/server/paths";
import type { ReleaseInfo, UpdateInfo, UpdateJob, UpdateStatus } from "@/lib/updateTypes";

/**
 * Software updates from GitHub releases.
 *
 * - The installed version is the `RELEASE` file the installer writes into the
 *   release directory ("dev" when running from a source checkout).
 * - The latest version is the newest (non-draft, non-prerelease) GitHub release
 *   of CAM_GRINDER_REPO.
 * - An update runs `install.sh` as the systemd unit cam-grinder-update.service
 *   (root, outside this server's cgroup — it restarts this server near the
 *   end). The kiosk user may start it through a polkit rule (deploy/setup.sh).
 *   Its output goes to `<data dir>/update.log`; progress lines look like
 *   `::progress <pct> <text>`, and the run ends with `::done <version>` or
 *   `::error <message>`.
 *
 * CAM_GRINDER_MOCK_UPDATE=1 simulates all of this for UI development.
 */

const execFileP = promisify(execFile);

const REPO = process.env.CAM_GRINDER_REPO || "eta0x31/cam-grinder";
const UNIT = "cam-grinder-update.service";
const UNIT_FILE = `/etc/systemd/system/${UNIT}`;
const LOG_PATH = path.join(DATA_DIR, "update.log");
const REBOOT_FLAG = "/run/cam-grinder/reboot-required";
const MOCK = !!process.env.CAM_GRINDER_MOCK_UPDATE;
/** A successful GitHub check is reused for this long. */
const CHECK_TTL_MS = 15 * 60 * 1000;
const LOG_CHUNK_MAX = 256 * 1024;

export class UpdateError extends Error {}

// --- Versions ----------------------------------------------------------------

let currentVersion: string | null = null;

export function getCurrentVersion(): string {
  if (MOCK) return process.env.CAM_GRINDER_MOCK_UPDATE_FROM || "v0.9.0";
  if (currentVersion == null) {
    try {
      currentVersion = readFileSync(path.join(RELEASE_DIR, "RELEASE"), "utf8").trim() || "dev";
    } catch {
      currentVersion = "dev";
    }
  }
  return currentVersion;
}

function parseVersion(v: string): number[] | null {
  const m = v.match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Is `latest` newer than the installed `current`? */
export function isNewer(latest: string, current: string): boolean {
  const l = parseVersion(latest);
  if (!l) return false;
  // Installed from the main branch: any release is an update.
  if (current === "main" || current.startsWith("main+")) return true;
  const c = parseVersion(current);
  if (!c) return false; // "dev" builds are never auto-updated
  for (let i = 0; i < 3; i++) if (l[i] !== c[i]) return l[i] > c[i];
  return false;
}

// --- GitHub check --------------------------------------------------------------

let lastCheck: { at: number; latest: ReleaseInfo | null; error: string | null } | null = null;

async function fetchLatest(): Promise<ReleaseInfo | null> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "cam-grinder-updater" },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (res.status === 404) return null; // no release yet
  // Rate limit (60 requests/h per IP without login): fall back to the release
  // page, which has no limit — the version, but no release notes.
  if (!res.ok) return fetchLatestFromPage();
  const r = (await res.json()) as {
    tag_name: string;
    name: string | null;
    body: string | null;
    published_at: string | null;
    html_url: string;
  };
  return {
    version: r.tag_name,
    name: r.name || r.tag_name,
    notes: r.body ?? "",
    publishedAt: r.published_at,
    url: r.html_url,
  };
}

/** github.com/<repo>/releases/latest redirects to .../releases/tag/<tag>. */
async function fetchLatestFromPage(): Promise<ReleaseInfo | null> {
  const res = await fetch(`https://github.com/${REPO}/releases/latest`, {
    method: "HEAD",
    headers: { "User-Agent": "cam-grinder-updater" },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const m = res.url.match(/\/releases\/tag\/([^/?#]+)$/);
  if (!m) return null; // no release yet
  const version = decodeURIComponent(m[1]);
  return { version, name: version, notes: "", publishedAt: null, url: res.url };
}

const MOCK_RELEASE: ReleaseInfo = {
  version: "v1.0.0",
  name: "v1.0.0",
  notes: "Simulated release (CAM_GRINDER_MOCK_UPDATE).\n\n- Example change one\n- Example change two",
  publishedAt: new Date().toISOString(),
  url: `https://github.com/${REPO}/releases`,
};

export async function getUpdateInfo(force = false): Promise<UpdateInfo> {
  const fresh = lastCheck && !lastCheck.error && Date.now() - lastCheck.at < CHECK_TTL_MS;
  if (force || !fresh) {
    try {
      const latest = MOCK ? MOCK_RELEASE : await fetchLatest();
      lastCheck = { at: Date.now(), latest, error: null };
    } catch (err) {
      const e = err as Error;
      const msg = e.name === "TimeoutError" ? "No answer from GitHub (offline?)" : e.message;
      lastCheck = { at: Date.now(), latest: lastCheck?.latest ?? null, error: msg };
    }
  }
  const current = getCurrentVersion();
  const latest = lastCheck?.latest ?? null;
  return {
    current,
    latest,
    available: !!latest && isNewer(latest.version, current),
    online: !lastCheck?.error,
    checkedAt: lastCheck ? new Date(lastCheck.at).toISOString() : null,
    error: lastCheck?.error ?? null,
    supported: MOCK || existsSync(UNIT_FILE),
    repo: REPO,
  };
}

// --- Running an update -----------------------------------------------------------

/** Set when this server started the unit; until its log appears, it is "starting". */
let startedAt: number | null = null;

async function unitActive(): Promise<boolean> {
  try {
    const { stdout } = await execFileP("systemctl", ["is-active", UNIT]);
    return /^(active|activating|reloading)/.test(stdout.trim());
  } catch (err) {
    // is-active exits non-zero for inactive/failed; stdout still says which.
    const out = (err as { stdout?: string }).stdout ?? "";
    return /^(activating|reloading)/.test(out.trim());
  }
}

export async function startUpdate(): Promise<void> {
  if (MOCK) return startMock();
  if (!existsSync(UNIT_FILE)) {
    throw new UpdateError("This installation cannot update itself (installed without install.sh).");
  }
  if (await unitActive()) return; // already running
  startedAt = Date.now();
  try {
    await execFileP("systemctl", ["start", "--no-block", UNIT]);
  } catch (err) {
    startedAt = null;
    const e = err as { stderr?: string; message: string };
    throw new UpdateError(`Could not start the updater: ${(e.stderr || e.message).trim()}`);
  }
}

function parseJob(log: string, running: boolean): UpdateJob {
  const job: UpdateJob = {
    state: running ? "running" : "idle",
    progress: 0,
    step: "",
    version: null,
    error: null,
    rebootRequired: existsSync(REBOOT_FLAG),
  };
  let sawAny = false;
  for (const line of log.split("\n")) {
    if (!line.startsWith("::")) continue;
    sawAny = true;
    const [, kind, rest = ""] = line.match(/^::(\S+)\s?(.*)$/) ?? [];
    if (kind === "progress") {
      const m = rest.match(/^(\d+)\s+(.*)$/);
      if (m) {
        job.progress = Number(m[1]);
        job.step = m[2];
      }
    } else if (kind === "done") {
      job.state = "done";
      job.version = rest.trim() || null;
      job.progress = 100;
    } else if (kind === "error") {
      job.state = "failed";
      job.error = rest.trim();
    } else if (kind === "reboot-required") {
      job.rebootRequired = true;
    }
  }
  if (job.state === "idle" && sawAny) {
    // Log of a run that ended without a result (killed, power loss).
    job.state = "failed";
    job.error = "The update was interrupted.";
  }
  return job;
}

/** The whole log (for the job state) and the part from `offset` on. */
async function readLog(offset: number) {
  const buf = await readFile(LOG_PATH);
  const reset = offset > buf.length;
  const from = reset ? 0 : offset;
  let end = Math.min(buf.length, from + LOG_CHUNK_MAX);
  if (end < buf.length) {
    // Cut at a line end, so no UTF-8 character is split.
    const nl = buf.lastIndexOf(10, end - 1);
    if (nl >= from) end = nl + 1;
  }
  return {
    whole: buf.toString("utf8"),
    text: buf.subarray(from, end).toString("utf8"),
    offset: end,
    reset,
  };
}

export async function getUpdateStatus(offset = 0): Promise<UpdateStatus> {
  if (MOCK) return mockStatus(offset);
  const running = await unitActive();
  let mtime = 0;
  try {
    mtime = (await stat(LOG_PATH)).mtimeMs;
  } catch {
    /* no log yet */
  }
  // Just started, the unit has not truncated the old log yet.
  if (startedAt && (mtime < startedAt || !mtime)) {
    if (running || Date.now() - startedAt < 15000) {
      return {
        job: { state: "running", progress: 0, step: "Starting the updater", version: null, error: null, rebootRequired: false },
        text: "",
        offset: 0,
        reset: offset > 0,
      };
    }
  }
  if (!mtime) {
    return { job: parseJob("", running), text: "", offset: 0, reset: offset > 0 };
  }
  const r = await readLog(offset);
  const job = parseJob(r.whole, running);
  if (job.state !== "running") startedAt = null;
  return { job, text: r.text, offset: r.offset, reset: r.reset };
}

export async function rebootMachine(): Promise<void> {
  if (MOCK) throw new UpdateError("Reboot is simulated (CAM_GRINDER_MOCK_UPDATE) — nothing happens.");
  try {
    await execFileP("systemctl", ["reboot"]);
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new UpdateError(`Reboot failed: ${(e.stderr || e.message).trim()}`);
  }
}

// --- Mock ----------------------------------------------------------------------

let mock: { start: number; lines: [number, string][] } | null = null;

function startMock() {
  const lines: [number, string][] = [];
  let t = 0;
  const add = (dt: number, l: string) => lines.push([(t += dt), l]);
  add(300, "::progress 2 Checking for the latest version");
  add(600, "Version: v1.0.0");
  add(300, "::progress 5 Downloading v1.0.0");
  add(1500, "::progress 8 Preparing release v1.0.0");
  add(500, "::progress 10 System setup");
  add(300, "::progress 12 Network configuration");
  add(400, "::progress 15 Installing system packages");
  for (let i = 0; i < 25; i++) add(120, `Get:${i + 1} http://deb.debian.org/debian trixie/main arm64 package-${i} [${(i * 37) % 900} kB]`);
  add(400, "Reading package lists...");
  add(300, "::progress 35 Node.js 22");
  add(300, "node v22.23.0");
  add(300, "::progress 40 App service and updater");
  add(300, "::progress 44 Kiosk session (labwc + Chromium, rotation 90)");
  add(300, "::progress 47 Boot splash and silent boot");
  add(300, "::progress 50 Hardware interfaces (GPIO, handwheel, PIO)");
  add(400, "Boot configuration changed — a reboot is required.");
  add(300, "::progress 55 Building the step daemon");
  add(800, "::progress 60 Installing Node packages");
  for (let i = 0; i < 10; i++) add(150, `Progress: resolved ${i * 40}, reused ${i * 40}, downloaded 0, added ${i * 38}`);
  add(400, "::progress 72 Building the app");
  for (const l of ["▲ Next.js 16.4.6", "  Creating an optimized production build ...", "✓ Compiled successfully", "✓ Generating static pages"]) add(900, l);
  add(500, "::progress 92 Starting the new version");
  add(2500, "::progress 97 Cleaning up");
  add(300, "::progress 100 Cam Grinder v1.0.0 is installed");
  add(100, "::reboot-required");
  add(100, "::done v1.0.0");
  mock = { start: Date.now(), lines };
}

function mockStatus(offset: number): UpdateStatus {
  if (!mock) return { job: parseJob("", false), text: "", offset: 0, reset: false };
  const elapsed = Date.now() - mock.start;
  const visible = mock.lines.filter(([at]) => at <= elapsed).map(([, l]) => l + "\n").join("");
  const finished = elapsed >= mock.lines[mock.lines.length - 1][0];
  const job = parseJob(visible, !finished);
  const reset = offset > visible.length;
  const from = reset ? 0 : offset;
  return { job, text: visible.slice(from), offset: visible.length, reset };
}

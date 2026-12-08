import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  configFromValues,
  getParam,
  PARAM_SECTIONS,
  STORED_PARAMS,
  validateParams,
} from "@/lib/machine/params";
import type { MachineConfig, MotionOutput } from "@/lib/types";
import { DATA_DIR } from "@/lib/server/paths";

/**
 * `config.yaml` in the data directory (lib/server/paths.ts). On the Raspberry
 * Pi it describes the physically installed machine; it lives outside the
 * release directories, so an update never touches it. Without a file every
 * parameter takes its default from the registry.
 *
 * The file is a small YAML with globally unique `key: number` entries, so it is
 * parsed with a regex and rewritten from the parameter registry
 * (lib/machine/params.ts) on save — no YAML library needed. Values missing in
 * an older file take their defaults.
 *
 * Every save also stores a complete copy in `config-history/` (one file per
 * save, with time stamp and comment) so earlier versions can be restored.
 */
export const CONFIG_PATH = path.join(DATA_DIR, "config.yaml");
export const HISTORY_DIR = path.join(DATA_DIR, "config-history");
/** Oldest versions beyond this count are deleted. */
const HISTORY_MAX = 500;

export class ConfigError extends Error {}

/** Read a `key: number` field (handles indentation and trailing comments). */
function readNumber(yaml: string, key: string): number | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = yaml.match(
    new RegExp(`^\\s*${escaped}\\s*:\\s*(-?\\d+(?:\\.\\d+)?(?:e-?\\d+)?)`, "m"),
  );
  return m ? Number.parseFloat(m[1]) : undefined;
}

function parseConfig(raw: string): MachineConfig {
  const values: Record<string, number | undefined> = {};
  for (const p of STORED_PARAMS) values[p.key] = readNumber(raw, p.key);
  return configFromValues(values);
}

export async function readConfig(): Promise<MachineConfig> {
  let raw: string;
  try {
    raw = await readFile(CONFIG_PATH, "utf8");
  } catch (err) {
    // Fresh install: run on the defaults until the first save writes the file.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return configFromValues({});
    throw new ConfigError(`Could not read config.yaml: ${(err as Error).message}`);
  }
  return parseConfig(raw);
}

/** Step/dir output settings (part of the machine config). */
export async function readMotionOutput(): Promise<MotionOutput> {
  return (await readConfig()).output;
}

/**
 * Validate an untrusted config (from the settings UI); throws ConfigError.
 * Only the registered parameters are taken over, anything else is dropped.
 */
export function validateConfig(input: unknown): MachineConfig {
  if (!input || typeof input !== "object") throw new ConfigError("Invalid config payload");
  const values: Record<string, number | undefined> = {};
  for (const p of STORED_PARAMS) {
    const v = getParam(input as MachineConfig, p);
    if (Number.isNaN(v)) throw new ConfigError(`${p.label}: missing`);
    values[p.key] = v;
  }
  const config = configFromValues(values);
  const errors = validateParams(config);
  if (errors.length) throw new ConfigError(errors.join("; "));
  return config;
}

function serialize(c: MachineConfig): string {
  let out =
    "# Cam Grinder machine configuration.\n" +
    "# Edited from the UI (Settings > Machine) — this file is rewritten on save,\n" +
    "# and every saved version is kept in config-history/.\n";
  for (const s of PARAM_SECTIONS) {
    const params = s.params.filter((p) => p.key && p.path);
    if (!params.length) continue;
    out += `\n# ${s.title}\n${s.id}:\n`;
    for (const p of params) {
      const v = getParam(c, p);
      const entry = `  ${p.key}: ${v}`;
      const unit = p.kind === "bool" ? "0/1" : p.unit;
      out += `${entry.padEnd(32)} # ${p.label}${unit ? ` [${unit}]` : ""}\n`;
    }
  }
  return out;
}

// --- History -----------------------------------------------------------------

export interface HistoryEntry {
  id: string;
  /** ISO time stamp of the save. */
  savedAt: string;
  comment: string;
  /** What produced the version: "ui", "restore", "accel-test", "initial". */
  source: string;
}

const ID_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9-]+Z(?:-[0-9]+)?$/;

function header(raw: string, name: string): string | undefined {
  const m = raw.match(new RegExp(`^# ${name}: (.*)$`, "m"));
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]) as string;
  } catch {
    return m[1];
  }
}

async function historyIds(): Promise<string[]> {
  try {
    const files = await readdir(HISTORY_DIR);
    return files
      .filter((f) => f.endsWith(".yaml") && ID_RE.test(f.slice(0, -5)))
      .map((f) => f.slice(0, -5))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** Saved versions, newest first. */
export async function listHistory(): Promise<HistoryEntry[]> {
  const ids = await historyIds();
  const out: HistoryEntry[] = [];
  for (const id of ids) {
    try {
      const raw = await readFile(path.join(HISTORY_DIR, `${id}.yaml`), "utf8");
      out.push({
        id,
        savedAt: header(raw, "savedAt") ?? id,
        comment: header(raw, "comment") ?? "",
        source: header(raw, "source") ?? "ui",
      });
    } catch {
      /* unreadable entry: skip */
    }
  }
  return out;
}

/** The config stored in one history version. */
export async function readHistoryConfig(id: string): Promise<{ entry: HistoryEntry; config: MachineConfig }> {
  if (!ID_RE.test(id)) throw new ConfigError("Invalid version id");
  let raw: string;
  try {
    raw = await readFile(path.join(HISTORY_DIR, `${id}.yaml`), "utf8");
  } catch {
    throw new ConfigError("Version not found");
  }
  return {
    entry: {
      id,
      savedAt: header(raw, "savedAt") ?? id,
      comment: header(raw, "comment") ?? "",
      source: header(raw, "source") ?? "ui",
    },
    config: parseConfig(raw),
  };
}

async function addHistory(body: string, comment: string, source: string, at = new Date()) {
  await mkdir(HISTORY_DIR, { recursive: true });
  const base = at.toISOString().replace(/[:.]/g, "-");
  const existing = new Set(await historyIds());
  let id = base;
  for (let i = 1; existing.has(id); i++) id = `${base}-${i}`;
  const oneLine = comment.replace(/[\r\n]+/g, " ").trim().slice(0, 500);
  const text =
    `# savedAt: ${JSON.stringify(at.toISOString())}\n` +
    `# comment: ${JSON.stringify(oneLine)}\n` +
    `# source: ${JSON.stringify(source)}\n` +
    body;
  const file = path.join(HISTORY_DIR, `${id}.yaml`);
  await writeFile(`${file}.tmp`, text, "utf8");
  await rename(`${file}.tmp`, file);
  // Keep the directory bounded.
  const ids = await historyIds();
  for (const old of ids.slice(HISTORY_MAX)) {
    await unlink(path.join(HISTORY_DIR, `${old}.yaml`)).catch(() => {});
  }
}

export interface SaveInfo {
  comment?: string;
  source?: string;
}

/**
 * Atomically rewrite config.yaml (write temp file, then rename) and store the
 * new version in the history. The very first save also records the config as
 * it was before, so it can always be restored.
 */
export async function writeConfig(c: MachineConfig, info: SaveInfo = {}): Promise<void> {
  if ((await historyIds()).length === 0) {
    try {
      const before = await readFile(CONFIG_PATH, "utf8");
      await addHistory(
        serialize(parseConfig(before)),
        "Configuration before the first save",
        "initial",
        new Date(Date.now() - 1),
      );
    } catch {
      /* no previous config.yaml */
    }
  }
  const body = serialize(c);
  await mkdir(DATA_DIR, { recursive: true });
  const tmp = `${CONFIG_PATH}.tmp`;
  await writeFile(tmp, body, "utf8");
  await rename(tmp, CONFIG_PATH);
  await addHistory(body, info.comment ?? "", info.source ?? "ui");
}

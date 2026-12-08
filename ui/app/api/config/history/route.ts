import { NextResponse } from "next/server";
import { diffParams } from "@/lib/machine/params";
import { applyConfigChange } from "@/lib/server/applyConfig";
import {
  ConfigError,
  listHistory,
  readConfig,
  readHistoryConfig,
  writeConfig,
} from "@/lib/server/configFile";

/**
 * Saved config versions (newest first). `?id=` returns one version's config.
 * `current` marks versions identical to the active config.yaml.
 */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  try {
    if (id) return NextResponse.json(await readHistoryConfig(id));
    const current = await readConfig();
    const list = await listHistory();
    // Only the newest matching version is flagged as the active one.
    let found = false;
    const out = [];
    for (const e of list) {
      let isCurrent = false;
      if (!found) {
        const { config } = await readHistoryConfig(e.id);
        isCurrent = diffParams(config, current).length === 0;
        found = isCurrent;
      }
      out.push({ ...e, current: isCurrent });
    }
    return NextResponse.json(out);
  } catch (err) {
    const status = err instanceof ConfigError ? 404 : 500;
    return NextResponse.json({ error: (err as Error).message }, { status });
  }
}

/** Restore a version: body `{ id, comment? }` — saved as a NEW version. */
export async function POST(req: Request) {
  let id: string;
  let comment = "";
  try {
    const body = await req.json();
    id = String(body?.id ?? "");
    if (typeof body?.comment === "string") comment = body.comment;
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  try {
    const { entry, config } = await readHistoryConfig(id);
    const before = await readConfig().catch(() => null);
    const when = new Date(entry.savedAt).toLocaleString("en-GB", {
      dateStyle: "short",
      timeStyle: "short",
    });
    const note = `Restored version of ${when}${entry.comment ? ` (“${entry.comment}”)` : ""}`;
    await writeConfig(config, {
      comment: comment ? `${comment} — ${note}` : note,
      source: "restore",
    });
    void applyConfigChange(before, config);
    return NextResponse.json(config);
  } catch (err) {
    const status = err instanceof ConfigError ? 404 : 500;
    return NextResponse.json({ error: (err as Error).message }, { status });
  }
}

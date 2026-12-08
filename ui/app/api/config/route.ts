import { NextResponse } from "next/server";
import {
  ConfigError,
  readConfig,
  validateConfig,
  writeConfig,
} from "@/lib/server/configFile";
import { applyConfigChange } from "@/lib/server/applyConfig";

/** Serves the machine configuration read from the repo-root `config.yaml`. */
export async function GET() {
  try {
    return NextResponse.json(await readConfig());
  } catch (err) {
    const msg =
      err instanceof ConfigError
        ? err.message
        : `Could not read config.yaml: ${(err as Error).message}`;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

/**
 * Validates and persists a full machine configuration (Settings > Machine).
 * Body: `{ config, comment?, source? }` (a bare config is accepted too). Every
 * save becomes a new version in the history.
 */
export async function PUT(req: Request) {
  let config;
  let comment = "";
  let source = "ui";
  try {
    const body = await req.json();
    const wrapped = body && typeof body === "object" && "config" in body;
    config = validateConfig(wrapped ? body.config : body);
    if (wrapped && typeof body.comment === "string") comment = body.comment;
    if (wrapped && typeof body.source === "string" && /^[a-z-]{1,20}$/.test(body.source)) {
      source = body.source;
    }
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
  try {
    const before = await readConfig().catch(() => null);
    await writeConfig(config, { comment, source });
    void applyConfigChange(before, config);
    return NextResponse.json(config);
  } catch (err) {
    return NextResponse.json(
      { error: `Could not write config.yaml: ${(err as Error).message}` },
      { status: 500 },
    );
  }
}

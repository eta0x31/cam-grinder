import { NextResponse } from "next/server";
import { getUpdateInfo, startUpdate, UpdateError } from "@/lib/server/update";

/**
 * Installed vs. latest GitHub release. `?check=1` asks GitHub now; otherwise a
 * recent check is reused.
 */
export async function GET(req: Request) {
  const force = new URL(req.url).searchParams.get("check") === "1";
  return NextResponse.json(await getUpdateInfo(force));
}

/** Start the update to the latest release (runs as a separate system unit). */
export async function POST() {
  try {
    await startUpdate();
    return NextResponse.json({ ok: true });
  } catch (err) {
    const status = err instanceof UpdateError ? 409 : 500;
    return NextResponse.json({ error: (err as Error).message }, { status });
  }
}

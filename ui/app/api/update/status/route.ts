import { NextResponse } from "next/server";
import { getUpdateStatus } from "@/lib/server/update";

/** Update progress + the log from `?offset=` on (poll while an update runs). */
export async function GET(req: Request) {
  const raw = Number(new URL(req.url).searchParams.get("offset") ?? 0);
  const offset = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  try {
    return NextResponse.json(await getUpdateStatus(offset));
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

import { connection, NextResponse } from "next/server";
import { getCurrentVersion } from "@/lib/server/update";

/**
 * The installed version. Cheap (no GitHub call): install.sh uses it as the
 * health check after an update, the kiosk to notice that it has to reload.
 */
export async function GET() {
  await connection(); // read at request time, never prerendered
  return NextResponse.json({ current: getCurrentVersion() });
}

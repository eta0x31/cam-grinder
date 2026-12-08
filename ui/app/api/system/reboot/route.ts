import { NextResponse } from "next/server";
import { rebootMachine } from "@/lib/server/update";

/** Reboot the Raspberry Pi (after an update that changed boot settings). */
export async function POST() {
  try {
    await rebootMachine();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

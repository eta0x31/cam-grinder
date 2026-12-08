import { NextResponse } from "next/server";
import { getStatus } from "@/lib/server/network";

/** Network status: interfaces, link type (LAN / Wi-Fi), IP addresses. */
export async function GET() {
  try {
    return NextResponse.json(await getStatus());
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message },
      { status: 500 },
    );
  }
}

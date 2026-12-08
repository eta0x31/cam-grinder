import { NextResponse } from "next/server";
import {
  connectWifi,
  disconnectWifi,
  forgetWifi,
  NetworkError,
  scanWifi,
} from "@/lib/server/network";

function fail(err: unknown) {
  const status = err instanceof NetworkError ? 400 : 500;
  return NextResponse.json({ error: (err as Error).message }, { status });
}

/** Visible Wi-Fi networks. `?rescan=1` forces a fresh scan (takes a few s). */
export async function GET(req: Request) {
  const rescan = new URL(req.url).searchParams.get("rescan") === "1";
  try {
    return NextResponse.json({ networks: await scanWifi(rescan) });
  } catch (err) {
    return fail(err);
  }
}

/** Connect: `{ ssid, password? }`. Resolves once NetworkManager is connected. */
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { ssid?: unknown; password?: unknown };
    if (typeof body.ssid !== "string") {
      return NextResponse.json({ error: "ssid required" }, { status: 400 });
    }
    const password =
      typeof body.password === "string" && body.password !== ""
        ? body.password
        : undefined;
    await connectWifi(body.ssid, password);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Without parameters: disconnect the Wi-Fi adapter.
 * With `?forget=<ssid>`: delete the saved profile(s) of that network.
 */
export async function DELETE(req: Request) {
  const forget = new URL(req.url).searchParams.get("forget");
  try {
    if (forget) await forgetWifi(forget);
    else await disconnectWifi();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}

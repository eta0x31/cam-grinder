import { readFile, realpath } from "node:fs/promises";
import { NextResponse } from "next/server";
import { getDevUsbDir } from "@/lib/devUsb";

/** Only files under these roots may be read back (defence against path abuse). */
const ALLOWED_ROOTS = ["/media", "/run/media", "/mnt"];
const MAX_BYTES = 20 * 1024 * 1024; // 20 MB — DXF profiles are tiny

/**
 * Returns the text of a DXF file selected from USB media. The path must resolve
 * (after symlink resolution) to a location under an allowed media root and must
 * carry a .dxf extension — so this endpoint can only ever read removable media.
 */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("path");
  if (!raw) {
    return NextResponse.json({ error: "missing path" }, { status: 400 });
  }
  if (!/\.dxf$/i.test(raw)) {
    return NextResponse.json({ error: "not a .dxf file" }, { status: 400 });
  }

  let resolved: string;
  try {
    resolved = await realpath(raw);
  } catch {
    return NextResponse.json({ error: "file not found" }, { status: 404 });
  }
  // In dev mode the virtual stick lives outside the media roots, so allow it too.
  const devDir = getDevUsbDir();
  let devReal: string | null = null;
  if (devDir) {
    try {
      devReal = await realpath(devDir);
    } catch {
      /* dev folder missing — ignore */
    }
  }

  const allowed =
    ALLOWED_ROOTS.some(
      (root) => resolved === root || resolved.startsWith(`${root}/`),
    ) ||
    (devReal != null &&
      (resolved === devReal || resolved.startsWith(`${devReal}/`)));
  if (!allowed) {
    return NextResponse.json({ error: "path not allowed" }, { status: 403 });
  }

  try {
    const buf = await readFile(resolved);
    if (buf.byteLength > MAX_BYTES) {
      return NextResponse.json({ error: "file too large" }, { status: 413 });
    }
    return new NextResponse(buf.toString("utf8"), {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: `could not read file: ${(err as Error).message}` },
      { status: 500 },
    );
  }
}

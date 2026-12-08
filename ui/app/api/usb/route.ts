import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { DEV_USB_DRIVE, getDevUsbDir } from "@/lib/devUsb";

/**
 * Roots where removable USB media is mounted, most-specific first. On the Pi,
 * deploy/setup.sh sets up a udev automount that mounts sticks under
 * /media/usb/<device>; the other roots catch a manually-mounted stick or a
 * desktop auto-mount. `/media/usb` precedes `/media` so a file found there is
 * attributed to its device folder (and the `/media` pass dedupes against it).
 */
const MEDIA_ROOTS = ["/media/usb", "/run/media", "/mnt", "/media"];
const MAX_DEPTH = 8;
const MAX_FILES = 2000;

export interface UsbDxfFile {
  /** File name shown to the user, e.g. "cam-profile.dxf". */
  name: string;
  /** Absolute path (opaque token passed back to /api/usb/file). */
  path: string;
  /** Size in kilobytes. */
  sizeKb: number;
  /** The USB drive (top-level mount folder) the file lives on. */
  drive: string;
  /** Folder segments from the drive root to the file, e.g. ["cams", "A"]. */
  dir: string[];
}

/** Recursively collect *.dxf files beneath a mount point. */
async function collectDxf(
  dir: string,
  drive: string,
  dirSegs: string[],
  out: UsbDxfFile[],
  seen: Set<string>,
): Promise<void> {
  if (dirSegs.length > MAX_DEPTH || out.length >= MAX_FILES) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // unreadable mount — skip
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return;
    if (entry.name.startsWith(".")) continue; // skip hidden / system dirs
    const full = path.join(/*turbopackIgnore: true*/ dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "System Volume Information") continue;
      await collectDxf(full, drive, [...dirSegs, entry.name], out, seen);
    } else if (entry.isFile() && /\.dxf$/i.test(entry.name)) {
      try {
        const canonical = await realpath(full);
        if (seen.has(canonical)) continue; // same file reached via another root
        seen.add(canonical);
        const info = await stat(full);
        out.push({
          name: entry.name,
          path: full,
          sizeKb: Math.max(1, Math.round(info.size / 1024)),
          drive,
          dir: dirSegs,
        });
      } catch {
        /* ignore */
      }
    }
  }
}

/** Lists DXF files found on inserted USB media. */
export async function GET() {
  const files: UsbDxfFile[] = [];
  const drives = new Set<string>();
  const seen = new Set<string>();

  for (const root of MEDIA_ROOTS) {
    let mounts;
    try {
      mounts = await readdir(root, { withFileTypes: true });
    } catch {
      continue; // root does not exist on this machine
    }
    for (const mount of mounts) {
      if (!mount.isDirectory() || mount.name.startsWith(".")) continue;
      // "/media/usb" is the automount container, scanned via its own root.
      if (root === "/media" && mount.name === "usb") continue;
      const mountPath = path.join(/*turbopackIgnore: true*/ root, mount.name);
      drives.add(mount.name);
      await collectDxf(mountPath, mount.name, [], files, seen);
    }
  }

  // Dev mode: surface a local folder (the repo's test-cams) as a virtual stick.
  const devDir = getDevUsbDir();
  if (devDir) {
    try {
      const info = await stat(devDir);
      if (info.isDirectory()) {
        drives.add(DEV_USB_DRIVE);
        await collectDxf(devDir, DEV_USB_DRIVE, [], files, seen);
      }
    } catch {
      // dev folder missing — ignore
    }
  }

  files.sort((a, b) => a.name.localeCompare(b.name));
  return NextResponse.json({ drives: [...drives], files });
}

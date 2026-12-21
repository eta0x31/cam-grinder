#!/usr/bin/env python3
"""Generate the Cam Grinder boot-splash artwork from the vdB logo STL.

The logo (vdB.stl next to this script) is a flat extrusion; its front cap faces are
rasterised (4x supersampled) into a clean 2D mark. From that we build:

  deploy/assets/splash/        Plymouth sprites (landscape + 90 deg CCW pre-rotated)
    logo.png  logo-r.png       vdB mark with a soft brushed-metal gradient
    glow.png  glow-r.png       faint teal halo behind the mark
    word.png  word-r.png       "CAM GRINDER" wordmark
    track.png track-r.png      thin progress track
    spark.png spark-r.png      the bright "grinding spark" that sweeps the track
  deploy/assets/boot-splash.png  full 1920x1200 still (labwc wallpaper so the
                                 hand-over from Plymouth to Chromium is seamless)

Plymouth draws on the portrait-native framebuffer before the compositor rotates,
so the *-r.png variants are rotated 90 deg CCW (same as the old boot logo); the
script picks the right set from the window aspect.

Usage:  python3 make_boot_splash.py [--stl PATH] [--font PATH.ttf]
Needs:  numpy, pillow
"""
from __future__ import annotations

import argparse
import glob
import os
import struct

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
OUT_DIR = os.path.join(REPO, "deploy", "assets", "splash")
STILL = os.path.join(REPO, "deploy", "assets", "boot-splash.png")

SCREEN_W, SCREEN_H = 1920, 1200          # landscape panel
BG = (11, 15, 20)                        # --color-bg of the UI
BG_CENTER = (22, 30, 40)                 # subtle lift behind the logo
METAL_TOP = (246, 248, 250)
METAL_BOTTOM = (168, 182, 196)
ACCENT = (45, 212, 191)                  # --color-accent
MUTED = (159, 176, 192)                  # --color-muted

LOGO_H = 330                             # on-screen logo height (px)
WORD_SIZE = 34
WORD_TRACKING = 0.42                     # letter spacing as fraction of size
TRACK_W, TRACK_H = 420, 2
SPARK_W, SPARK_H = 140, 14
SS = 4                                   # supersampling factor

# Landscape layout (shared with cam-grinder.script, keep in sync).
LOGO_CY = 520                            # logo centre y
WORD_Y = 790                             # wordmark top y
TRACK_Y = 880                            # track centre y


def read_stl(path: str) -> np.ndarray:
    """Return (n, 3, 3) triangle vertices plus (n, 3) normals of a binary STL."""
    with open(path, "rb") as f:
        f.read(80)
        (n,) = struct.unpack("<I", f.read(4))
        rec = np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
        data = np.frombuffer(f.read(n * rec.itemsize), dtype=rec, count=n)
    return data["v"].astype(float)


def logo_mask(stl: str, height: int) -> Image.Image:
    """Rasterise the STL front cap (normal -Y, viewed from the front: X right, Z up)."""
    tris = read_stl(stl)
    e1, e2 = tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    nrm = np.cross(e1, e2)
    nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
    ymin = tris[:, :, 1].min()
    cap = (nrm[:, 1] < -0.99) & (np.abs(tris[:, :, 1] - ymin).max(axis=1) < 1e-3)
    cap_tris = tris[cap]
    xs, zs = tris[:, :, 0], tris[:, :, 2]
    x0, x1, z0, z1 = xs.min(), xs.max(), zs.min(), zs.max()
    scale = height * SS / (z1 - z0)
    w, h = int(round((x1 - x0) * scale)), height * SS
    img = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(img)
    for t in cap_tris:
        d.polygon([((x - x0) * scale, (z1 - z) * scale) for x, _, z in t], fill=255)
    return img.resize((w // SS, height), Image.LANCZOS)


def vertical_gradient(size, top, bottom) -> Image.Image:
    w, h = size
    t = np.linspace(0, 1, h)[:, None, None]
    # Ease so the bright upper part dominates, like light from above.
    t = t ** 1.6
    rgb = np.array(top) * (1 - t) + np.array(bottom) * t
    return Image.fromarray(np.repeat(rgb, w, axis=1).astype(np.uint8), "RGB")


def rgba(color_img: Image.Image, alpha: Image.Image) -> Image.Image:
    out = color_img.convert("RGBA")
    out.putalpha(alpha)
    return out


def make_logo(mask: Image.Image) -> Image.Image:
    metal = vertical_gradient(mask.size, METAL_TOP, METAL_BOTTOM)
    # A faint diagonal sheen across the strokes.
    w, h = mask.size
    yy, xx = np.mgrid[0:h, 0:w]
    sheen = np.exp(-(((xx - 0.55 * w) + 0.9 * (yy - 0.35 * h)) / (0.12 * w)) ** 2)
    arr = np.asarray(metal).astype(float)
    arr = arr + sheen[..., None] * 18
    metal = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")
    return rgba(metal, mask)


def make_glow(mask: Image.Image) -> Image.Image:
    pad = 160
    big = Image.new("L", (mask.width + 2 * pad, mask.height + 2 * pad), 0)
    big.paste(mask, (pad, pad))
    blur = big.filter(ImageFilter.GaussianBlur(70))
    alpha = blur.point(lambda v: int(min(255, v * 0.42)))
    return rgba(Image.new("RGB", big.size, ACCENT), alpha)


def find_font(explicit: str | None) -> str | None:
    if explicit:
        return explicit
    hits = sorted(glob.glob(os.path.join(REPO, "ui", "node_modules", ".pnpm", "next@*",
                                  "node_modules", "next", "dist", "compiled",
                                  "@vercel", "og", "Geist-Regular.ttf")))
    return hits[-1] if hits else None


def make_word(text: str, font_path: str | None) -> Image.Image:
    size = WORD_SIZE * SS
    font = ImageFont.truetype(font_path, size) if font_path else ImageFont.load_default(size)
    track = int(size * WORD_TRACKING)
    widths = [font.getlength(c) for c in text]
    total = int(sum(widths) + track * (len(text) - 1))
    asc, desc = font.getmetrics()
    img = Image.new("L", (total + 4 * SS, asc + desc + 4 * SS), 0)
    d = ImageDraw.Draw(img)
    x = 2 * SS
    for c, w in zip(text, widths):
        d.text((x, 2 * SS), c, font=font, fill=255)
        x += w + track
    img = img.crop(img.getbbox())
    img = img.resize((img.width // SS, img.height // SS), Image.LANCZOS)
    return rgba(Image.new("RGB", img.size, MUTED), img)


def make_track() -> Image.Image:
    w, h = TRACK_W, TRACK_H
    x = np.linspace(-1, 1, w)
    fade = np.clip(1 - np.abs(x) ** 6, 0, 1)            # fade the ends out
    a = (fade * 70).astype(np.uint8)
    alpha = Image.fromarray(np.repeat(a[None, :], h, axis=0), "L")
    return rgba(Image.new("RGB", (w, h), MUTED), alpha)


def make_spark() -> Image.Image:
    w, h = SPARK_W, SPARK_H
    yy, xx = np.mgrid[0:h, 0:w]
    cx, cy = w / 2 - 0.5, h / 2 - 0.5
    core = np.exp(-((xx - cx) / (w * 0.22)) ** 2 - ((yy - cy) / 1.1) ** 2)
    halo = np.exp(-((xx - cx) / (w * 0.30)) ** 2 - ((yy - cy) / (h * 0.28)) ** 2) * 0.35
    a = np.clip(core + halo, 0, 1)
    col = np.array(ACCENT, float)[None, None, :] * (1 - core[..., None] * 0.6) \
        + np.array((235, 255, 250), float)[None, None, :] * (core[..., None] * 0.6)
    img = Image.fromarray(np.clip(col, 0, 255).astype(np.uint8), "RGB")
    return rgba(img, Image.fromarray((a * 255).astype(np.uint8), "L"))


def make_background() -> Image.Image:
    w, h = SCREEN_W, SCREEN_H
    yy, xx = np.mgrid[0:h, 0:w]
    r = np.sqrt(((xx - w / 2) / (w * 0.55)) ** 2 + ((yy - LOGO_CY) / (h * 0.6)) ** 2)
    t = np.clip(r, 0, 1)[..., None] ** 1.3
    rgb = np.array(BG_CENTER) * (1 - t) + np.array(BG) * t
    return Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), "RGB")


def save_pair(img: Image.Image, name: str) -> None:
    img.save(os.path.join(OUT_DIR, f"{name}.png"), optimize=True)
    img.rotate(90, expand=True).save(os.path.join(OUT_DIR, f"{name}-r.png"), optimize=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stl", default=os.path.join(HERE, "vdB.stl"))
    ap.add_argument("--font", default=None, help="TTF for the wordmark (default: Geist)")
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)

    mask = logo_mask(args.stl, LOGO_H)
    logo, glow = make_logo(mask), make_glow(mask)
    word = make_word("CAM GRINDER", find_font(args.font))
    track, spark = make_track(), make_spark()
    bg = make_background()

    for img, name in ((logo, "logo"), (glow, "glow"), (word, "word"),
                      (track, "track"), (spark, "spark")):
        save_pair(img, name)
    save_pair(bg, "background")

    # Full still for the compositor wallpaper (no moving parts).
    still = bg.convert("RGBA")
    cx = SCREEN_W // 2
    still.alpha_composite(glow, (cx - glow.width // 2, LOGO_CY - glow.height // 2))
    still.alpha_composite(logo, (cx - logo.width // 2, LOGO_CY - logo.height // 2))
    still.alpha_composite(word, (cx - word.width // 2, WORD_Y))
    still.alpha_composite(track, (cx - track.width // 2, TRACK_Y - track.height // 2))
    still.convert("RGB").save(STILL, optimize=True)
    print(f"logo {logo.size}, word {word.size} -> {OUT_DIR}, {STILL}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Play a video on the sign: cut a strip, scale it to the display, preview, upload.

    python tools/video.py clip.mp4                       # writes clip.preview.gif, sends nothing
    KO5G_HOST=<ip> python tools/video.py clip.mp4 --send

macOS only (frames are decoded with tools/video_frames.swift). Sound is ignored. Uploading replaces
everything stored on the sign.
"""
import argparse
import glob
import os
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageDraw, ImageEnhance

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
W, H = 288, 16


def decode(video, fps, start, duration, tmp):
    binary = os.path.join(tmp, "video_frames")
    subprocess.run(["swiftc", "-O", os.path.join(HERE, "video_frames.swift"), "-o", binary], check=True)
    subprocess.run([binary, video, tmp, str(fps), str(start), str(duration)], check=True)
    return sorted(glob.glob(os.path.join(tmp, "f*.png")))


def convert(path, a):
    im = Image.open(path).convert("RGB")
    # strip over the full video width: "height" and "y" are fractions of the video height
    h = max(1, round(im.height * a.height))
    top = max(0, min(im.height - h, round(im.height * a.y - h / 2)))
    im = im.crop((0, top, im.width, top + h)).resize((W // a.tiles, H), Image.BOX)
    im = ImageEnhance.Color(im).enhance(a.saturation)
    # LEDs are linear, video is gamma coded: without this the picture looks washed out
    im = im.point([min(255, round(255 * (v / 255) ** a.gamma * a.brightness)) for v in range(256)] * 3)
    out = Image.new("RGB", (W, H))
    for i in range(a.tiles):
        out.paste(im, (i * im.width + (W - a.tiles * im.width) // 2, 0))
    return out


def led(im, scale=4):
    """Draw every pixel as a dot, roughly like the sign."""
    out = Image.new("RGB", (W * scale, H * scale))
    d = ImageDraw.Draw(out)
    for y in range(H):
        for x in range(W):
            # the screen preview is gamma coded again, so undo the LED correction
            c = tuple(round(255 * (v / 255) ** (1 / 2.2)) for v in im.getpixel((x, y)))
            d.ellipse([x * scale, y * scale, x * scale + scale - 2, y * scale + scale - 2], fill=c)
    return out


def progress_bar():
    """Callback for Display.upload: percentage, elapsed and remaining time on one line."""
    t0 = time.time()

    def show(_spot, i, n):
        part, spent = i / n, time.time() - t0
        filled = int(30 * part)
        left = spent / part - spent
        print(f"\r[{'#' * filled}{'.' * (30 - filled)}] {part:4.0%}  frame {i}/{n}  "
              f"{spent:3.0f} s, about {left:3.0f} s left ", end="", flush=True)
        if i == n:
            print("\nsent, waiting for the sign to finish storing ...", flush=True)

    return show


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--fps", type=int, default=20)
    ap.add_argument("--start", type=float, default=0)
    ap.add_argument("--duration", type=float, default=0, help="seconds, 0 = whole video")
    ap.add_argument("--y", type=float, default=0.5, help="centre of the strip, 0 = top, 1 = bottom")
    ap.add_argument("--height", type=float, default=0.5,
                    help="strip height as part of the video height (about 0.1 = undistorted for 16:9)")
    ap.add_argument("--tiles", type=int, default=1, help="copies side by side (keeps proportions)")
    ap.add_argument("--gamma", type=float, default=2.2)
    ap.add_argument("--brightness", type=float, default=1.0)
    ap.add_argument("--saturation", type=float, default=1.1)
    ap.add_argument("--preview", help="preview GIF (default: next to the video)")
    ap.add_argument("--preview-seconds", type=float, default=8)
    ap.add_argument("--send", action="store_true", help="upload to the sign (replaces its content)")
    a = ap.parse_args()

    with tempfile.TemporaryDirectory() as tmp:
        images = [convert(p, a) for p in decode(a.video, a.fps, a.start, a.duration, tmp)]
    if not images:
        ap.error("no frames in that time range")
    units = max(1, round(100 / a.fps))                      # frame duration in 10 ms steps
    print(f"{len(images)} frames, {len(images) * units / 100:.1f} s")

    if not a.send:
        path = a.preview or os.path.splitext(a.video)[0] + ".preview.gif"
        shown = [led(im) for im in images[: int(a.preview_seconds * a.fps)]]
        shown[0].save(path, save_all=True, append_images=shown[1:], duration=units * 10, loop=0)
        print(f"preview: {path} (nothing was sent)")
        return

    from ko5g import Display, frames as fr, wifi
    display = Display()
    with wifi.session(display.conn.host):
        upload(display, fr, images, units)


def upload(display, fr, images, units):
    spot = fr.build_spot(display.config, images, units, "Video")
    print(f"uploading {len(spot['frames'])} frames, {sum(map(len, spot['frames'])) / 1e6:.1f} MB ...")
    display.upload([spot], progress=progress_bar(), log=lambda *_: None)
    print("done")


if __name__ == "__main__":
    main()

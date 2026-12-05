#!/usr/bin/env python3
"""生成 Fx Browser 的 assets/icon.iconset + assets/icon.icns。

用法：
  python3 scripts/make-icon.py --glyph bs-globe --palette blue
  python3 scripts/make-icon.py --glyph tabler-browser --palette ink --preview /tmp/preview.png

glyph 说明见 assets/icon-src/LICENSES.md，全部为 ISC/MIT 许可的开源图标。
"""
import argparse, os, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from svgrender import render  # noqa: E402
from PIL import Image, ImageDraw, ImageFilter  # noqa: E402
import numpy as np  # noqa: E402

SIZE = 1024
PALETTES = {
    "blue": ((62, 116, 255), (26, 58, 196)),
    "ink": ((38, 56, 96), (14, 22, 44)),
    "teal": ((38, 188, 196), (16, 108, 150)),
    "violet": ((124, 106, 255), (58, 40, 170)),
}


def squircle(n=SIZE, exp=4.6):
    a = n / 2
    m = Image.new("L", (n, n), 0)
    px = m.load()
    for y in range(n):
        dy = abs((y + 0.5) - n / 2) / a
        for x in range(n):
            dx = abs((x + 0.5) - n / 2) / a
            v = dx ** exp + dy ** exp
            if v <= 1:
                px[x, y] = 255
            elif v < 1.05:
                px[x, y] = int(255 * (1 - (v - 1) / 0.05))
    return m


def background(palette):
    top, bottom = PALETTES[palette]
    im = Image.new("RGB", (SIZE, SIZE))
    d = ImageDraw.Draw(im)
    for y in range(SIZE):
        t = y / (SIZE - 1)
        d.line([(0, y), (SIZE, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    hi = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(hi).ellipse([-SIZE * 0.4, -SIZE * 0.95, SIZE * 1.4, SIZE * 0.45], fill=44)
    return Image.composite(Image.new("RGB", (SIZE, SIZE), (255, 255, 255)), im, hi.filter(ImageFilter.GaussianBlur(70)))


def fitted(glyph, box=0.60):
    src = os.path.join(ROOT, "assets", "icon-src", glyph + ".svg")
    im = render(src, 900)
    bb = im.split()[3].point(lambda v: 255 if v > 40 else 0).getbbox()
    if not bb:
        raise SystemExit("glyph 渲染为空：" + src)
    im = im.crop(bb)
    target = int(SIZE * box)
    sc = target / max(im.size)
    im = im.resize((max(1, int(im.size[0] * sc)), max(1, int(im.size[1] * sc))), Image.LANCZOS)
    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    canvas.alpha_composite(im, ((SIZE - im.size[0]) // 2, (SIZE - im.size[1]) // 2))
    return canvas


def compose(glyph, palette):
    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    canvas.paste(background(palette), (0, 0), squircle())
    canvas.alpha_composite(fitted(glyph))
    return canvas


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--glyph", default="bs-globe")
    ap.add_argument("--palette", default="blue", choices=sorted(PALETTES))
    ap.add_argument("--preview", default="")
    ap.add_argument("--no-icns", action="store_true")
    a = ap.parse_args()

    master = compose(a.glyph, a.palette)
    assets = os.path.join(ROOT, "assets")
    iconset = os.path.join(assets, "icon.iconset")
    if os.path.isdir(iconset):
        shutil.rmtree(iconset)
    os.makedirs(iconset)
    specs = [(16, "icon_16x16.png"), (32, "icon_16x16@2x.png"), (32, "icon_32x32.png"),
             (64, "icon_32x32@2x.png"), (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"),
             (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"), (512, "icon_512x512.png"),
             (1024, "icon_512x512@2x.png")]
    for px, name in specs:
        master.resize((px, px), Image.LANCZOS).save(os.path.join(iconset, name))
    if a.preview:
        master.save(a.preview)
    print("iconset:", iconset, len(specs), "files")
    if not a.no_icns:
        out = os.path.join(assets, "icon.icns")
        subprocess.run(["iconutil", "-c", "icns", iconset, "-o", out], check=True)
        print("icns:", out, os.path.getsize(out), "bytes")
        chk = Image.open(out)
        print("verify:", chk.size, os.path.basename(out))


if __name__ == "__main__":
    main()

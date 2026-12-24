"""Builds the nagi wordmark, the small "n" mark and the Windows icon.

Run from the repository root, after `pnpm install`:

    python -m venv <temp folder>
    <temp folder>/Scripts/python -m pip install -r assets/requirements.txt
    <temp folder>/Scripts/python assets/brand/build.py

The letters start from Newsreader (SIL Open Font License, see
assets/licences/Newsreader-OFL.txt) and are then redrawn: the dot is a true
circle, the lower loop of the g is wider and level, sharp corners are eased and
every pair is spaced by hand.
"""

import functools
import io
import math
from pathlib import Path

import pathops
from fontTools import subset
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "assets/brand"
FONT = (
    ROOT / "node_modules/@fontsource-variable/newsreader/files"
    "/newsreader-latin-standard-normal.woff2"
)
INK, PAPER, GREY = "#1f1f1e", "#ecebe7", "#d8d8d6"
KAPPA = 0.5522847498

# Contours are lists of ("M" | "L" | "Q" | "C", points), y up, 2000 units per em.


@functools.cache
def four_letters():
    """Newsreader cut down to "nagi", so making an instance takes milliseconds."""
    font = TTFont(FONT)
    options = subset.Options(layout_features=[], notdef_outline=False)
    cutter = subset.Subsetter(options)
    cutter.populate(text="nagi")
    cutter.subset(font)
    font.flavor = None
    out = io.BytesIO()
    font.save(out)
    return out.getvalue()


@functools.cache
def letter(char, opsz, wght):
    font = instantiateVariableFont(TTFont(io.BytesIO(four_letters())), {"opsz": opsz, "wght": wght})
    pen = DecomposingRecordingPen(font.getGlyphSet())
    font.getGlyphSet()[font.getBestCmap()[ord(char)]].draw(pen)
    contours, current = [], []
    for op, args in pen.value:
        if op == "moveTo":
            current = [("M", [args[0]])]
        elif op == "lineTo":
            current.append(("L", [args[0]]))
        elif op == "qCurveTo":
            # TrueType leaves the on-curve points between controls implied.
            for i, control in enumerate(args[:-1]):
                last = i == len(args) - 2
                nxt = args[i + 1]
                end = nxt if last else ((control[0] + nxt[0]) / 2, (control[1] + nxt[1]) / 2)
                current.append(("Q", [control, end]))
        elif op == "closePath":
            contours.append(current)
    return contours


def union(contours):
    """Merges overlapping strokes so the published outlines are clean to edit."""
    path = pathops.Path()
    pen = path.getPen()
    for c in contours:
        for op, pts in c:
            {"M": pen.moveTo, "L": pen.lineTo, "Q": pen.qCurveTo, "C": pen.curveTo}[op](*pts)
        pen.closePath()
    path.simplify(fix_winding=True, keep_starting_points=True)
    names = {"moveTo": "M", "lineTo": "L", "qCurveTo": "Q", "curveTo": "C"}
    out = []
    for contour in path.contours:
        rec = DecomposingRecordingPen(None)
        contour.draw(rec)
        out.append([])
        for op, pts in rec.value:
            if op == "qCurveTo" and len(pts) > 2:
                for i, ctrl in enumerate(pts[:-1]):
                    nxt = pts[i + 1]
                    end = nxt if i == len(pts) - 2 else ((ctrl[0] + nxt[0]) / 2, (ctrl[1] + nxt[1]) / 2)
                    out[-1].append(("Q", [ctrl, end]))
            elif op in names:
                out[-1].append((names[op], list(pts)))
    return out


def warp(contours, fn):
    return [[(op, [fn(*p) for p in pts]) for op, pts in c] for c in contours]


def ease_corners(contour, radius):
    """Rounds corners where two straight edges meet, as metal type wears."""
    segs = contour[1:]
    if math.dist(segs[-1][1][-1], contour[0][1][0]) > 0.5:
        segs = segs + [("L", [contour[0][1][0]])]
    n = len(segs)
    ends = [s[1][-1] for s in segs]
    out = []

    def toward(a, b, r):
        d = math.dist(a, b)
        t = min(r, d * 0.4) / d
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

    def is_corner(i):
        return segs[i][0] == "L" and segs[(i + 1) % n][0] == "L"

    start = ends[-1]
    if is_corner(n - 1):
        start = toward(ends[-1], ends[0], radius)
    out.append(("M", [start]))
    for i, (op, pts) in enumerate(segs):
        if is_corner(i):
            out.append(("L", [toward(ends[i], ends[i - 1], radius)]))
            out.append(("Q", [ends[i], toward(ends[i], ends[(i + 1) % n], radius)]))
        else:
            out.append((op, pts))
    return out


def circle(cx, cy, r):
    k = r * KAPPA
    return [
        ("M", [(cx + r, cy)]),
        ("C", [(cx + r, cy + k), (cx + k, cy + r), (cx, cy + r)]),
        ("C", [(cx - k, cy + r), (cx - r, cy + k), (cx - r, cy)]),
        ("C", [(cx - r, cy - k), (cx - k, cy - r), (cx, cy - r)]),
        ("C", [(cx + k, cy - r), (cx + r, cy - k), (cx + r, cy)]),
    ]


def wordmark():
    cut = {"opsz": 40, "wght": 430}
    n, a, g, i = (letter(c, **cut) for c in "nagi")

    def level_loop(x, y):
        # Widens the g progressively below the baseline and flattens its foot.
        depth = min(1, max(0, (40 - y) / 300))
        x = 480 + (x - 480) * (1 + 0.075 * depth)
        if y < -250:
            y = -250 + (y + 250) * 0.93
        return x, y

    g = warp(g, level_loop)
    dot = min(i, key=lambda c: -max(p[1] for _, pts in c for p in pts))
    stem = next(c for c in i if c is not dot)
    # Centred on the stem's right two thirds, where the eye puts the weight.
    i = [stem, circle(284, 1290, 140)]

    x, letters = 0, []
    for glyph, advance in ((n, 1128), (a, 950), (g, 1034), (i, 0)):
        letters.append([ease_corners(c, 13) for c in union(warp(glyph, lambda px, py, x=x: (px + x, py)))])
        x += advance
    return letters


def bounds(contours):
    pts = [p for c in contours for poly in [flatten(c)] for p in poly]
    xs, ys = zip(*pts)
    return min(xs), min(ys), max(xs), max(ys)


def flatten(contour, steps=24):
    out, at = [], None
    for op, pts in contour:
        if op in "ML":
            out.append(pts[0])
        else:
            for s in range(1, steps + 1):
                t, u = s / steps, 1 - s / steps
                ctrl = [at, *pts]
                w = [u * u, 2 * u * t, t * t] if op == "Q" else [u**3, 3 * u * u * t, 3 * u * t * t, t**3]
                out.append(tuple(sum(k * p[d] for k, p in zip(w, ctrl)) for d in (0, 1)))
        at = pts[-1]
    return out


def path_data(contours, to):
    parts = []
    for c in contours:
        for op, pts in c:
            parts.append(op + " ".join(f"{v:.1f}".rstrip("0").rstrip(".") for p in pts for v in to(*p)))
        parts.append("Z")
    return "".join(parts)


def svg(width, height, body, label="nagi"):
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width:g} {height:g}" '
        f'role="img" aria-label="{label}">\n{body}\n</svg>\n'
    )


def write_wordmark():
    letters = wordmark()
    x0, y0, x1, y1 = bounds([c for l in letters for c in l])
    s = 0.1
    w, h = round((x1 - x0) * s, 1), round((y1 - y0) * s, 1)

    def drawing(fill, pad=0):
        to = lambda x, y: ((x - x0) * s + pad, (y1 - y) * s + pad)
        rows = [
            f'  <path id="{name}" d="{path_data(l, to)}"/>' for name, l in zip("nagi", letters)
        ]
        return f'<g fill="{fill}" fill-rule="nonzero">\n' + "\n".join(rows) + "\n</g>"

    pad = 90
    size = (w + 2 * pad, h + 2 * pad)
    backed = lambda bg, ink: svg(*size, f'<rect width="100%" height="100%" fill="{bg}"/>\n{drawing(ink, pad)}')
    (OUT / "nagi.svg").write_text(svg(w, h, drawing("currentColor")), "utf-8", newline="\n")
    (OUT / "nagi-on-grey.svg").write_text(backed(GREY, INK), "utf-8", newline="\n")
    (OUT / "nagi-on-dark.svg").write_text(backed("#1f1f1e", PAPER), "utf-8", newline="\n")
    return [c for l in letters for c in l]


# size: (optical size, weight, left, top, right, baseline) in pixels. Small sizes
# use a sturdier cut and land the stems and serifs on whole pixels.
ICON = {
    16: (6, 640, 2, 4, 14, 12),
    24: (6, 600, 3, 6, 21, 18),
    32: (10, 580, 5, 8, 27, 24),
    48: (16, 540, 8, 12.5, 40, 36),
    64: (24, 500, 11, 17, 53, 48),
    128: (40, 460, 23, 35, 105, 95),
    256: (40, 440, 47, 70, 209, 190),
}


def fill(size, scale, contours):
    """Antialiased mask, by even-odd so counters stay open."""
    big = size * scale
    total = Image.new("L", (big, big), 0)
    for c in contours:
        one = Image.new("L", (big, big), 0)
        # Pillow paints the far edge too, so pull it back half a sample.
        pts = [(x * scale - 0.5, y * scale - 0.5) for x, y in flatten(c)]
        ImageDraw.Draw(one).polygon(pts, fill=255)
        total = ImageChops.difference(total, one)
    return total.resize((size, size), Image.BOX)


def icon_drawing(size):
    opsz, wght, left, top, right, base = ICON[size]
    n = union(letter("n", opsz, wght))
    x0, y0, x1, y1 = bounds(n)
    sx, sy = (right - left) / (x1 - x0), (base - top) / (y1 - y0)
    return warp(n, lambda x, y: (left + (x - x0) * sx, base - (y - y0) * sy))


def icon(size):
    scale = 16 if size <= 64 else 8
    big = size * scale
    tile = Image.new("L", (big, big), 0)
    ImageDraw.Draw(tile).rounded_rectangle((0, 0, big - 1, big - 1), radius=big * 0.22, fill=255)
    tile = tile.resize((size, size), Image.BOX)
    out = Image.new("RGBA", (size, size), GREY)
    out.paste(INK, mask=fill(size, scale, icon_drawing(size)))
    out.putalpha(tile)
    return out


def write_icon():
    n = icon_drawing(256)
    d = path_data(n, lambda x, y: (x, y))
    (OUT / "n.svg").write_text(
        svg(256, 256, f'<path fill="currentColor" d="{d}"/>', "n"), "utf-8", newline="\n"
    )
    (OUT / "icon.svg").write_text(
        svg(256, 256, f'<rect width="256" height="256" rx="56" fill="{GREY}"/>\n<path fill="{INK}" d="{d}"/>'),
        "utf-8",
        newline="\n",
    )
    images = [icon(s) for s in ICON]
    # Written by hand so every size keeps its own drawing instead of a resample.
    blobs = []
    for im in images:
        buf = io.BytesIO()
        im.save(buf, "PNG", optimize=True)
        blobs.append(buf.getvalue())
    head = (0).to_bytes(2, "little") + (1).to_bytes(2, "little") + len(images).to_bytes(2, "little")
    offset = 6 + 16 * len(images)
    for im, blob in zip(images, blobs):
        side = im.width % 256
        head += bytes([side, side, 0, 0]) + (1).to_bytes(2, "little") + (32).to_bytes(2, "little")
        head += len(blob).to_bytes(4, "little") + offset.to_bytes(4, "little")
        offset += len(blob)
    (ROOT / "src-tauri/icons/icon.ico").write_bytes(head + b"".join(blobs))
    return images


def main():
    write_wordmark()
    write_icon()


if __name__ == "__main__":
    main()

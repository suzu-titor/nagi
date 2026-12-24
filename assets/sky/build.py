"""Draws the greeting's cloud. Run like assets/brand/build.py.

An original procedural cloud: thousands of soft, noise-broken puffs piled into
a cumulus outline, lit from the upper left, painted back to front. The same
seed always draws the same cloud. Colours come from a light and a dusk ramp.
"""

import math
from pathlib import Path

import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parent
W, H = 640, 360  # painted small and enlarged; the cloud has no hard edges
SIZE = (1280, 720)
rng = np.random.default_rng(23)

# Puff piles: centre x, centre y, width, height (fractions), number of puffs.
PILES = [
    (0.70, 0.62, 0.42, 0.24, 900),
    (0.80, 0.42, 0.24, 0.30, 900),
    (0.62, 0.52, 0.18, 0.22, 600),
    (0.94, 0.50, 0.22, 0.34, 700),
    (0.45, 0.66, 0.20, 0.13, 420),
    (0.28, 0.71, 0.16, 0.06, 200),
    (0.88, 0.72, 0.30, 0.14, 500),
]


def noise(h, w, octaves, base):
    out = np.zeros((h, w))
    for o in range(octaves):
        cells = base * 2**o
        grid = Image.fromarray((rng.random((cells * h // w + 2, cells + 2)) * 255).astype("uint8"))
        out += np.asarray(grid.resize((w, h), Image.BICUBIC), float) / 255 / 2**o
    out -= out.min()
    return out / out.max()


def main():
    detail = noise(H, W, 6, 7).astype(np.float32)
    light = np.zeros((H, W), np.float32)
    alpha = np.zeros((H, W), np.float32)
    puffs = []
    for cx, cy, w, h, count in PILES:
        for _ in range(count):
            a, r = rng.random() * math.tau, math.sqrt(rng.random())
            dx, dy = math.cos(a) * r, math.sin(a) * r
            if dy > 0:
                dy *= 0.45  # flat base, billowing top
            size = (0.030 + 0.050 * rng.random() ** 2) * W * (1.15 - 0.55 * r) * (0.55 + h * 1.7)
            puffs.append((rng.random(), (cx + dx * w / 1.6) * W, (cy + dy * h / 1.1) * H, size, dx, dy))
    puffs.sort()
    for depth, x, y, size, dx, dy in puffs:
        r = int(size * 1.6) + 1
        x0, x1, y0, y1 = max(0, int(x) - r), min(W, int(x) + r), max(0, int(y) - r), min(H, int(y) + r)
        if x1 <= x0 or y1 <= y0:
            continue
        nx = (np.arange(x0, x1, dtype=np.float32) - x)[None, :] / size
        ny = (np.arange(y0, y1, dtype=np.float32) - y)[:, None] / size
        broken = detail[y0:y1, x0:x1]
        d = np.sqrt(nx * nx + ny * ny) + (broken - 0.5) * 0.9
        a = np.clip(1.05 - d, 0, 1) ** 1.6 * 0.32
        lit = 0.60 - 0.20 * nx - 0.26 * ny - 0.12 * dx - 0.26 * dy + 0.16 * (broken - 0.5) + 0.10 * depth
        light[y0:y1, x0:x1] = light[y0:y1, x0:x1] * (1 - a) + np.clip(lit, 0, 1) * a
        alpha[y0:y1, x0:x1] = alpha[y0:y1, x0:x1] * (1 - a) + a

    tone = np.clip(light / np.maximum(alpha, 1e-3), 0, 1)
    # Thin edges scatter light, so they never go darker than the body.
    tone = np.maximum(tone, 0.74 * np.clip(1 - alpha / 0.6, 0, 1))
    # Lose the underside and the left tail into the sky.
    v = np.linspace(0, 1, H)[:, None]
    u = np.linspace(0, 1, W)[None, :]
    alpha = alpha * np.clip((0.90 - v) / 0.24, 0, 1) ** 1.2 * np.clip((u - 0.10) / 0.22, 0, 1)
    for name, ramp in {
        "cloud-day": [(0.25, (158, 178, 200)), (0.5, (206, 214, 222)), (0.72, (247, 243, 235)), (1, (255, 253, 248))],
        "cloud-dusk": [(0.25, (48, 52, 74)), (0.5, (84, 80, 104)), (0.72, (146, 122, 132)), (1, (214, 172, 158))],
    }.items():
        stops = [s for s, _ in ramp]
        rgb = np.stack([np.interp(tone, stops, [c[i] for _, c in ramp]) for i in range(3)], -1)
        # Colour and alpha are enlarged apart, or thin edges pick up black.
        im = Image.fromarray(rgb.round().astype("uint8"), "RGB").resize(SIZE, Image.BICUBIC)
        im.putalpha(Image.fromarray((alpha * 255).round().astype("uint8"), "L").resize(SIZE, Image.BICUBIC))
        im.save(OUT / f"{name}.webp", quality=72, alpha_quality=80, method=4, exact=True)


if __name__ == "__main__":
    main()

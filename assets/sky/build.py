"""Paints the sky's clouds and paper grain. Run like assets/brand/build.py.

The pictures hold no colour: the upper half of each is its light and shade, the lower
half how thick it is. src/features/sky/clouds.ts colours them for the hour and weather,
so noon and moonlight fall on the same cloud. The deck repeats from side to side.

An original procedural painting: a low bank of cumulus running off the right
edge, with wisps trailing to the left. Hundreds of billows are laid from back to
front. Each has a crisp, noise-broken crown and a base that melts into the ones
below, lit warm from the upper left with cool shadow to the right. The same seed
always gives the same picture.
"""

from pathlib import Path

import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parent
W, H = 1440, 720
rng = np.random.default_rng(41)

# The bank's outline: billow centres (x, y) and radius, as fractions of the height.
MASSES = [
    (1.80, 0.44, 0.20), (1.73, 0.29, 0.125), (1.86, 0.25, 0.095), (2.00, 0.52, 0.25),
    (1.62, 0.55, 0.15), (1.37, 0.60, 0.135), (1.27, 0.68, 0.10), (1.48, 0.69, 0.16),
    (1.74, 0.71, 0.22), (1.98, 0.76, 0.24), (1.17, 0.735, 0.075),
]  # fmt: skip
# Thin streaks: x, y, half width, half height.
WISPS = [(0.80, 0.835, 0.34, 0.020), (0.44, 0.862, 0.24, 0.012), (1.20, 0.855, 0.42, 0.024),
         (1.10, 0.50, 0.12, 0.010), (1.24, 0.455, 0.07, 0.007)]  # fmt: skip

# The deck that closes the sky.
DECK_W, DECK_H = 1600, 600


def noise(octaves, base):
    out = np.zeros((H, W), np.float32)
    for o in range(octaves):
        cells = base * 2**o
        grid = (rng.random((cells // 2 + 2, cells + 2)) * 255).astype("uint8")
        out += np.asarray(Image.fromarray(grid).resize((W, H), Image.BICUBIC), np.float32) / 2**o
    out -= out.min()
    return out / out.max() - 0.5


def streaks():
    """Noise drawn out along the wind."""
    grid = (rng.random((130, 9)) * 255).astype("uint8")
    return np.asarray(Image.fromarray(grid).resize((W, H), Image.BICUBIC), np.float32) / 255 - 0.5


def smooth(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def billows():
    """Large forms first, then smaller ones crowding their lit crowns."""
    out = []
    for cx, cy, r in MASSES:
        out.append((cy - r * 1.2, cx, cy, r, 0.1))
        for _ in range(int(170 * r) + 14):
            angle = rng.uniform(-np.pi * 1.06, np.pi * 0.06)
            reach = rng.uniform(0.25, 0.94) ** 0.6
            size = r * rng.uniform(0.17, 0.46) * (1.25 - 0.5 * reach)
            x, y = cx + np.cos(angle) * r * reach, cy + np.sin(angle) * r * reach
            # The side of the mass facing the light lifts every billow on it.
            facing = -0.62 * np.cos(angle) * reach - 0.40 * np.sin(angle) * reach
            # Low billows sit in soft reflected light, or they look like boulders.
            low = smooth(0.55, 0.75, y)
            facing = facing * (1 - 0.5 * low)
            size *= 1 - 0.35 * low
            out.append((y + rng.uniform(-0.05, 0.05), x, y, size, facing))
    return sorted(out)


def paint():
    broad, fine = noise(4, 14), noise(5, 48)
    tone = np.zeros((H, W), np.float32)
    alpha = np.zeros((H, W), np.float32)
    for _, cx, cy, r, facing in billows():
        cx, cy, r = cx * H, cy * H, r * H
        reach = int(r * 1.35) + 2
        x0, x1 = max(0, int(cx) - reach), min(W, int(cx) + reach)
        y0, y1 = max(0, int(cy) - reach), min(H, int(cy) + reach)
        if x1 <= x0 or y1 <= y0:
            continue
        window = (slice(y0, y1), slice(x0, x1))
        nx = (np.arange(x0, x1, dtype=np.float32) - cx)[None, :] / r
        ny = (np.arange(y0, y1, dtype=np.float32) - cy)[:, None] / r
        ragged = broad[window] * 0.5 + fine[window] * 0.34
        d = np.sqrt(nx * nx + ny * ny) + ragged
        edge = max(0.02, 2.2 / r)
        a = 1 - smooth(1 - edge * 2, 1, d)
        a *= 1 - 0.94 * smooth(-0.35, 0.72, ny + ragged)
        lit = 0.62 - 0.15 * nx - 0.25 * ny + 0.36 * facing + 0.30 * fine[window] - 0.10 * d
        tone[window] = tone[window] * (1 - a) + lit * a
        alpha[window] += (1 - alpha[window]) * a
    tone /= np.maximum(alpha, 1e-3)

    # Whole-bank light: warm at the upper left, falling into cool shadow.
    v = np.linspace(0, 1, H, dtype=np.float32)[:, None]
    u = np.linspace(0, W / H, W, dtype=np.float32)[None, :]
    tone += 0.10 - 0.22 * smooth(1.2, 2.0, u) - 0.24 * smooth(0.45, 0.85, v)
    # Broken steps of tone read as brush strokes rather than an airbrush.
    stepped = np.floor((tone + fine * 0.05) * 9 + 0.5) / 9
    tone = np.clip(0.45 * tone + 0.55 * stepped, 0, 1)
    # The base dissolves into haze above the horizon.
    alpha *= 1 - smooth(0.66, 0.90, v + broad * 0.16)
    wind = streaks()
    for cx, cy, w, h in WISPS:
        d = ((u - cx) / w) ** 2 + ((v - cy + broad * 0.03) / h) ** 2 + wind * 2.2 + fine * 0.8
        a = (1 - smooth(-0.5, 1.2, d)) * 0.7
        total = a + alpha * (1 - a)
        tone = (0.80 * a + tone * alpha * (1 - a)) / np.maximum(total, 1e-3)
        alpha = total
    return np.clip(tone, 0, 1), np.clip(alpha, 0, 1)


def rolls():
    """Flat clumps in rows: small and far at the horizon, broad overhead and in front."""
    out = []
    for row, v in enumerate(np.linspace(0.95, 0.0, 13)):
        near = 1 - v
        r = 0.035 + 0.135 * near**1.25
        count = max(4, round(DECK_W / DECK_H / (r * 2.7)))
        for i in range(count):
            x = (i + 0.5 * (row % 2) + rng.uniform(-0.3, 0.3)) / count * DECK_W / DECK_H
            y = v + rng.uniform(-0.8, 0.8) * r
            size = r * rng.uniform(0.7, 1.25)
            # Which of them stay when the sky only half closes.
            stays = rng.uniform(0.30, 1.0)
            clump = [(y - size * 0.3, x, y, size * 0.9, 0.0, stays)]
            for _ in range(26):
                along = rng.uniform(-1, 1)
                up = rng.uniform(-0.75, 0.25) * np.sqrt(1 - along * along)
                facing = -0.45 * along - 0.55 * up
                part = size * rng.uniform(0.26, 0.55) * (1.1 - 0.45 * abs(along))
                clump.append((y + up * size * 0.7, x + along * size * 1.75,
                              y + up * size * 0.62, part, facing, stays))  # fmt: skip
            out.append(sorted(clump))
    return [b for clump in out for b in clump]


def deck():
    """A sky of cloud that repeats from side to side."""

    def wrapped(cells):
        g = (rng.random((cells // 3 + 2, cells)) * 255).astype("uint8")
        g = np.concatenate([g[:, -3:], g, g[:, :3]], 1)
        step = DECK_W / cells
        wide = Image.fromarray(g).resize((round(step * (cells + 6)), DECK_H), Image.BICUBIC)
        return np.asarray(wide, np.float32)[:, round(step * 3) :][:, :DECK_W] / 255 - 0.5

    broad = sum(wrapped(16 * 2**o) / 2**o for o in range(4)) * 0.6
    fine = sum(wrapped(50 * 2**o) / 2**o for o in range(4)) * 0.6
    tone = 0.46 + 0.22 * broad
    # Thin cloud behind them all, which only a closed sky shows.
    thick = 0.20 + 0.12 * broad
    for _, cx, cy, r, facing, stays in rolls():
        cx, cy, r = cx * DECK_H, cy * DECK_H, r * DECK_H
        reach = int(r * 1.5) + 2
        y0, y1 = max(0, int(cy) - reach), min(DECK_H, int(cy) + reach)
        if y1 <= y0:
            continue
        xs = np.arange(int(cx) - reach, int(cx) + reach)
        ys = np.arange(y0, y1)
        window = np.ix_(ys, xs % DECK_W)
        nx = ((xs - cx) / r / 1.18)[None, :].astype(np.float32)
        ny = ((ys - cy) / r)[:, None].astype(np.float32)
        ragged = broad[window] * 0.42 + fine[window] * 0.38
        d = np.sqrt(nx * nx + ny * ny) + ragged
        a = 1 - smooth(1 - max(0.10, 7 / r), 1, d)
        a *= 1 - 0.96 * smooth(-0.45, 0.62, ny + ragged)
        lit = 0.60 - 0.13 * nx - 0.27 * ny + 0.34 * facing + 0.24 * fine[window] - 0.10 * d
        tone[window] = tone[window] * (1 - a) + lit * a
        thick[window] = thick[window] * (1 - a) + stays * a
    stepped = np.floor((tone + fine * 0.05) * 9 + 0.5) / 9
    return np.clip(0.55 * tone + 0.45 * stepped, 0, 1), np.clip(thick, 0, 1)


def save(name, tone, thick):
    both = np.concatenate([tone, thick])
    image = Image.fromarray((both * 255).round().astype("uint8"), "L").convert("RGB")
    image.save(OUT / f"{name}.webp", quality=80, method=6)


def main():
    tone, alpha = paint()
    # A middle tone where there is no cloud, so no dark rim is pressed into its edge.
    save("bank", np.where(alpha > 0.01, tone, 0.6), alpha)
    # A small repeating tile of paper grain, which also hides gradient banding.
    grain = Image.new("LA", (128, 128))
    value = rng.normal(0, 1, (128, 128))
    grain.putdata([(255 if g > 0 else 0, min(8, round(abs(g) * 2.6))) for g in value.ravel()])
    grain.save(OUT / "grain.png", optimize=True)
    save("deck", *deck())


if __name__ == "__main__":
    main()

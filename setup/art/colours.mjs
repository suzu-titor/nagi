// Writes src/colours.rs: the hours from night to dawn, in the colours of Nagi's own sky.
// Run it again when those change: node setup/art/colours.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const vite = await createServer({
  root,
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const load = (path) => vite.ssrLoadModule(`/src/${path}.ts`);
const { skyPaint } = await load("features/sky/palette");
const { sceneFor } = await load("features/sky/scene");
const { NAGI_DARK, NAGI_LIGHT } = await load("features/themes/presets");
const { mix, rgb } = await load("lib/colour");

const base = sceneFor({ time: 0, place: null, weather: { kind: "clear", wind: 2 } });
const at = (altitude, theme) =>
  skyPaint({ ...base, sun: { altitude, rising: true } }, theme, theme);
/** A dark page is no light to end a sky with. Over water the last of it stays the sky's own. */
const low = (p) =>
  p.tone === "dark"
    ? [mix(p.sky[3], p.sky[2], 0.6), mix(p.sky[2], p.glow.color, 0.08 + 0.4 * p.glow.alpha)]
    : [p.sky[3], p.page];
const flat = (p) => ({
  dark: p.tone === "dark",
  sky: [...p.sky.slice(0, 3), ...low(p)],
  cloud: [...p.bank],
  glow: p.glow.color,
  warmth: p.glow.alpha,
  stars: p.stars,
  moon: p.moon,
});
const between = (a, b, by) => {
  const all = (x, y) => x.map((c, i) => mix(c, y[i], by));
  const one = (x, y) => x + (y - x) * by;
  return {
    dark: by < 0.5,
    sky: all(a.sky, b.sky),
    cloud: all(a.cloud, b.cloud),
    glow: mix(a.glow, b.glow, by),
    warmth: one(a.warmth, b.warmth),
    stars: one(a.stars, b.stars),
    moon: one(a.moon, b.moon),
  };
};

const STEPS = 24;
/** The welcome's first sky has the sun at 0. */
const height = (t, from, to) => from + (to - from) * t;
const toLight = (t) => {
  if (t <= 0.4) return flat(at(height(t / 0.4, -13, -5), NAGI_DARK));
  if (t >= 0.75) return flat(at(height((t - 0.75) / 0.25, -3, 0), NAGI_LIGHT));
  return between(flat(at(-5, NAGI_DARK)), flat(at(-3, NAGI_LIGHT)), (t - 0.4) / 0.35);
};
const toDark = (t) => flat(at(height(t, -13, 0), NAGI_DARK));

const colour = (hex) =>
  `0x${rgb(hex)
    .map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("")}`;
const real = (v) => {
  const short = String(Math.round(v * 1000) / 1000);
  return short.includes(".") ? short : `${short}.0`;
};
const hour = (h) => `    Hour {
        dark: ${h.dark},
        sky: [${h.sky.map(colour).join(", ")}],
        cloud: [${h.cloud.map(colour).join(", ")}],
        glow: ${colour(h.glow)},
        warmth: ${real(h.warmth)},
        stars: ${real(h.stars)},
        moon: ${real(h.moon)},
    },`;
const table = (name, of) => {
  const all = Array.from({ length: STEPS + 1 }, (_, i) => hour(of(i / STEPS)));
  return `pub const ${name}: [Hour; ${STEPS + 1}] = [\n${all.join("\n")}\n];`;
};

writeFileSync(
  new URL("../src/colours.rs", import.meta.url),
  `//! Night to dawn. Written by art/colours.mjs from the colours of Nagi's own sky.

use crate::sky::Hour;

/// For a computer with light windows.
${table("LIGHT", toLight)}

/// For a computer with dark windows.
${table("DARK", toDark)}
`,
);
await vite.close();

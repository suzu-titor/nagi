import { describe, expect, it } from "vitest";
import { contrast, mix } from "../../lib/colour";
import type { Theme } from "../../lib/theme";
import { HOLIDAY, NAGI_DARK, NAGI_LIGHT, PRESETS } from "../themes/presets";
import { isDark, skyPaint, underWords } from "./palette";
import { type Kind, type Scene, sceneFor } from "./scene";

const KINDS: Kind[] = [
  ...(["clear", "cloudy", "overcast", "fog", "rain", "heavy", "snow", "thunder"] as const),
];
const HEIGHTS = [-40, -14, -11, -8, -5, -3.01, -3, -1, 0, 2, 5, 9, 14, 30, 60];

function scenes(): { name: string; scene: Scene }[] {
  const base = (kind: Kind, festive: boolean) =>
    sceneFor({ time: 0, place: null, weather: { kind, wind: 6 }, festive });
  return [...KINDS.map((k) => [k, false] as const), ["clear", true] as const].flatMap(
    ([kind, festive]) =>
      HEIGHTS.flatMap((altitude) =>
        [true, false].map((rising) => ({
          name: `${kind}${festive ? " at Christmas" : ""}, ${altitude}° ${rising ? "rising" : "setting"}`,
          scene: { ...base(kind, festive), sun: { altitude, rising } },
        })),
      ),
  );
}
const worn = (scene: Scene, theme: Theme) =>
  isDark(scene) && theme.base === "light" ? NAGI_DARK : theme;

describe("the colours of the sky", () => {
  it.each([...PRESETS, ...HOLIDAY].map((t) => [t.name, t] as const))(
    "%s keeps every word readable at every hour, in every weather",
    (_name, theme) => {
      const bad: string[] = [];
      for (const { name, scene } of scenes()) {
        const paint = skyPaint(scene, worn(scene, theme), theme);
        const under = underWords(paint, scene.cover);
        const least = Math.min(...under.map((c) => contrast(paint.ink, c)));
        if (least < 4.5) bad.push(`${name}: ${least.toFixed(2)}`);
        // The fill of a button that lies on the sky.
        const [, r, g, b, a] = /rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/.exec(paint.field) ?? [];
        const film = `#${[r, g, b].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`;
        for (const c of paint.sky) {
          const on = contrast(paint.ink, mix(c, film, Number(a)));
          if (on < 4.5) bad.push(`${name}, a button: ${on.toFixed(2)}`);
        }
      }
      expect(bad).toEqual([]);
    },
  );

  it("changes too slowly to see from one minute to the next, but for the one step at dusk", () => {
    // The sun moves a quarter of a degree a minute at most.
    const at = (altitude: number, theme: Theme) => {
      const scene = { ...sceneFor({ time: 0, place: null, weather: null }) };
      scene.sun = { altitude, rising: false };
      return skyPaint(scene, worn(scene, theme), theme);
    };
    for (const theme of [NAGI_LIGHT, NAGI_DARK]) {
      for (let altitude = 40; altitude > -30; altitude -= 0.25) {
        const [before, after] = [at(altitude, theme), at(altitude - 0.25, theme)];
        if (before.tone !== after.tone) {
          expect(altitude).toBe(-3);
          continue;
        }
        before.sky.forEach((colour, i) => {
          expect(contrast(colour, after.sky[i] as string), `${altitude}°`).toBeLessThan(1.09);
        });
      }
    }
  });

  it("has stars and a moon at night, and hides them behind cloud", () => {
    const night = (kind: Kind) => {
      const scene = sceneFor({ time: 0, place: null, weather: { kind, wind: 3 } });
      return skyPaint({ ...scene, sun: { altitude: -30, rising: true } }, NAGI_DARK);
    };
    expect(night("clear")).toMatchObject({ stars: 1, moon: 1 });
    expect(night("overcast")).toMatchObject({ stars: 0, moon: 0 });
    const noon = sceneFor({ time: 0, place: null, weather: null, alwaysDay: true });
    expect(skyPaint(noon, NAGI_LIGHT)).toMatchObject({ stars: 0, moon: 0, tone: "light" });
  });
});

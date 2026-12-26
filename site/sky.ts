/**
 * The sky behind the page. Its colours, clouds, moon, rain and snow are Nagi's own code, the
 * same that paints the start screen. Only the sea under it is made for this page.
 */

import { type Name, painting, shades } from "../src/features/sky/clouds";
import { createFalling, type Falling } from "../src/features/sky/falling";
import { drawMoon } from "../src/features/sky/heavens";
import { gradient, type SkyPaint, skyPaint } from "../src/features/sky/palette";
import { type Kind, type Scene, sceneFor } from "../src/features/sky/scene";
import { NAGI_DARK, NAGI_LIGHT } from "../src/features/themes/presets";
import { mix, rgb } from "../src/lib/colour";
import { FRAGMENT, VERTEX } from "./shader";

/** The day of this page, from dawn to night. Between DUSK and DARK the ink changes over. */
export const DUSK = 3;
export const DARK = 4;

/** The height of the sun at a point of the page's day, and the side it is on. */
function sunOf(day: number): [altitude: number, rising: boolean] {
  if (day < 1) return [2 + day * 13, true];
  if (day < 2) return [15 - (day - 1) * 11, false];
  if (day < 3) return [4 - (day - 2) * 6.9, false];
  if (day < 5) return [-3.1 - (day - 4) * 4.9, false];
  return [-8 - Math.min(1, day - 5) * 7, false];
}

const over = (a: SkyPaint, b: SkyPaint, by: number): SkyPaint => {
  const all = <T extends readonly string[]>(x: T, y: T) =>
    x.map((c, i) => mix(c, y[i] as string, by)) as unknown as T;
  const near = by < 0.5 ? a : b;
  return {
    ...near,
    sky: all(a.sky, b.sky),
    page: mix(a.page, b.page, by),
    bank: all(a.bank, b.bank),
    deck: all(a.deck, b.deck),
    stars: a.stars + (b.stars - a.stars) * by,
    moon: a.moon + (b.moon - a.moon) * by,
    glow: {
      color: mix(a.glow.color, b.glow.color, by),
      alpha: a.glow.alpha + (b.glow.alpha - a.glow.alpha) * by,
    },
  };
};

export type Weather = Extract<Kind, "clear" | "cloudy" | "rain" | "snow">;

function look(day: number, weather: Weather): { scene: Scene; paint: SkyPaint } {
  const wind = { clear: 2, cloudy: 5, rain: 6, snow: 2.5 }[weather];
  const base = sceneFor({ time: Date.now(), place: null, weather: { kind: weather, wind } });
  const at = (when: number) => {
    const [altitude, rising] = sunOf(when);
    const scene: Scene = { ...base, sun: { altitude, rising } };
    return { scene, paint: skyPaint(scene, when < DARK ? NAGI_LIGHT : NAGI_DARK, NAGI_LIGHT) };
  };
  if (day <= DUSK || day >= DARK) return at(day);
  const [light, dark] = [at(DUSK - 0.001), at(DARK)];
  return { scene: dark.scene, paint: over(light.paint, dark.paint, day - DUSK) };
}

export interface View {
  /** 0 at dawn to 6 at night. */
  day: number;
  /** Where the sea begins, as a part of the window's height. Over 1 there is none. */
  horizon: number;
  weather: Weather;
}

export interface Backdrop {
  /** Goes there smoothly, or at once for those who want no movement. */
  show: (view: View) => void;
  touch: (x: number, y: number, strength: number) => void;
}

const RINGS = 8;
const within = (v: number) => Math.min(1, Math.max(0, v));
const colourOf = (hex: string) => rgb(hex).map((v) => v / 255);

function compile(gl: WebGL2RenderingContext): WebGLProgram | null {
  const made = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      console.warn(gl.getShaderInfoLog(shader));
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  return gl.getProgramParameter(made, gl.LINK_STATUS) ? made : null;
}

/**
 * @param still   whether nothing may move by itself
 * @param inked   told whenever the words need the other ink
 */
export function backdrop(
  root: HTMLElement,
  first: View,
  still: () => boolean,
  inked: (paint: SkyPaint) => void,
): Backdrop {
  const canvas = root.querySelector<HTMLCanvasElement>(".sky-paint") as HTMLCanvasElement;
  const rain = root.querySelector<HTMLCanvasElement>(".sky-fall") as HTMLCanvasElement;
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  let want = first;
  const now = { ...first };
  /** How far the sky has gone from one weather to the next. */
  let cover = 0;
  let falling: Falling | null | undefined;
  let fallen = 0;
  let program: WebGLProgram | null = null;
  let at: Record<string, WebGLUniformLocation | null> = {};
  let [width, height, scale] = [0, 0, 1];
  let clock = 0;
  let last = 0;
  let wind = still() ? 0 : 1;
  let frame = 0;
  let painted = "";
  let view = look(first.day, first.weather);
  const have: Partial<Record<Name, boolean>> = {};
  const rings: [x: number, y: number, age: number, strength: number][] = [];

  const map = (unit: number) => {
    if (!gl) return;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, unit === 1 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  };

  const prepare = () => {
    if (!gl) return;
    program = compile(gl);
    if (!program) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    at = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i += 1) {
      const name = gl.getActiveUniform(program, i)?.name.replace("[0]", "") ?? "";
      at[name] = gl.getUniformLocation(program, name);
    }
    for (let unit = 0; unit < 4; unit += 1) {
      map(unit);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array(4),
      );
    }
    ["bankMap", "deckMap", "colours", "moonMap"].forEach((name, unit) => {
      gl.uniform1i(at[name] ?? null, unit);
    });
    painted = "";
    for (const [name, unit] of [
      ["bank", 0],
      ["deck", 1],
    ] as const) {
      void painting(name)
        .then((p) => {
          gl.activeTexture(gl.TEXTURE0 + unit);
          const [w, h] = [p.width, p.height];
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, w, h, 0, gl.RG, gl.UNSIGNED_BYTE, p.data);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          have[name] = true;
          wake();
        })
        // Without the clouds there is still a sky.
        .catch(() => {});
    }
    const face = document.createElement("canvas");
    drawMoon(face, 96, view.scene.moon, false);
    gl.activeTexture(gl.TEXTURE3);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, face);
  };

  /** The colours, when the hour or the weather has moved. */
  const mixColours = () => {
    const key = `${now.day.toFixed(3)} ${want.weather}`;
    if (key === painted) return;
    const tone = view.paint.tone;
    view = look(now.day, want.weather);
    if (!painted || tone !== view.paint.tone) inked(view.paint);
    painted = key;
    if (!gl || !program) {
      root.style.background = gradient(view.paint);
      return;
    }
    target = {
      sky: [...view.paint.sky, view.paint.page].flatMap(colourOf),
      bank: shades(view.paint.bank),
      deck: shades(view.paint.deck),
    };
  };
  let target: { sky: number[]; bank: Uint8Array; deck: Uint8Array } | null = null;
  /** What is on screen now. It follows the target, so new weather comes in softly. */
  let mixed: { sky: Float32Array; clouds: Float32Array } | null = null;

  const settleColours = (by: number): boolean => {
    if (!target || !gl) return false;
    const clouds = [target.bank, target.deck];
    if (!mixed) {
      mixed = {
        sky: Float32Array.from(target.sky),
        clouds: Float32Array.from([...target.bank, ...target.deck]),
      };
    } else {
      let far = 0;
      target.sky.forEach((v, i) => {
        const have = mixed as NonNullable<typeof mixed>;
        const step = (v - (have.sky[i] as number)) * by;
        far = Math.max(far, Math.abs(step));
        have.sky[i] = (have.sky[i] as number) + step;
      });
      clouds.forEach((from, row) => {
        for (let i = 0; i < from.length; i += 1) {
          const have = (mixed as NonNullable<typeof mixed>).clouds;
          const o = row * 768 + i;
          have[o] = (have[o] as number) + ((from[i] as number) - (have[o] as number)) * by;
        }
      });
      if (far < 0.0004) return false;
    }
    const pixels = Uint8Array.from(mixed.clouds, (v) => Math.round(v));
    gl.activeTexture(gl.TEXTURE2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 2, 0, gl.RGB, gl.UNSIGNED_BYTE, pixels);
    return true;
  };

  /** Where the words are, so that rain and snow leave them alone. */
  const words = (): [number, number, number, number] =>
    width > 960
      ? [0, height * 0.24, width * 0.46, height * 0.82]
      : [0, height * 0.2, width, height * 0.72];

  const resize = () => {
    width = root.clientWidth;
    height = root.clientHeight;
    // Clouds and water are soft. More than this cannot be seen, and costs a phone its battery.
    scale = Math.min(width > 900 ? 1.25 : 1.5, devicePixelRatio || 1);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    gl?.viewport(0, 0, canvas.width, canvas.height);
    falling?.size(width, height, words());
    wake();
  };

  const paint = () => {
    if (!gl || !program || !mixed) return;
    const { scene, paint: p } = view;
    const sea = now.horizon * height;
    const one = (name: string, v: number) => gl.uniform1f(at[name] ?? null, v);
    const small = width < 720;
    gl.uniform2f(at.size ?? null, width, height);
    one("scale", canvas.width / width);
    one("horizon", sea);
    one("time", clock % 3600);
    one("wind", wind);
    gl.uniform3fv(at.sky ?? null, mixed.sky);
    gl.uniform4f(
      at.glow ?? null,
      ...(colourOf(p.glow.color) as [number, number, number]),
      p.glow.alpha,
    );
    one("cover", have.deck ? cover : 0);
    one("stars", p.stars);
    one("moon", p.moon * within((now.day - 4.8) / 0.9));
    one("dim", have.bank ? 1 - 0.3 * cover : 0);
    // The bank stands on the horizon at the right, and moves a little less than the page.
    const tall = Math.min(sea * (small ? 0.5 : 0.86), width * (small ? 0.5 : 0.46));
    const shift = (now.day - first.day) * width * 0.012;
    gl.uniform4f(
      at.bank ?? null,
      width - tall * 2 + shift + tall * (small ? 0.3 : 0.06),
      sea - tall,
      tall * 2,
      tall,
    );
    gl.uniform4f(
      at.moonAt ?? null,
      width * (small ? 0.91 : 0.71),
      Math.min(height * (small ? 0.1 : 0.21), sea * 0.4),
      small ? 19 : 31,
      0,
    );
    const wide = Math.max(1600, width);
    gl.uniform2f(at.deckSize ?? null, wide, Math.min(sea * 0.92, 900));
    one("drift", clock * (1.2 + scene.wind * 0.9));
    const flat = new Float32Array(RINGS * 4);
    rings.forEach((r, i) => {
      flat.set(r, i * 4);
    });
    gl.uniform4fv(at.rings ?? null, flat);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const fall = () => {
    const { scene, paint: p } = view;
    if (scene.falls && falling === undefined) {
      falling = createFalling(rain);
      falling?.size(width, height, words());
    }
    rain.style.opacity = String(fallen);
    if (!falling || !fallen) return;
    if (!scene.falls) return falling.clear();
    const { color, alpha } = p.falling;
    const { amount, wind: blows } = scene;
    falling.draw({ kind: scene.falls, amount, wind: blows, color, alpha, hush: 0.12 }, clock + 40);
  };

  const step = (time: number) => {
    frame = 0;
    const calm = still();
    const passed = last ? Math.min(0.1, (time - last) / 1000) : 0.016;
    last = time;
    const follow = calm ? 1 : 1 - Math.exp(-passed * 5.5);
    now.day += (want.day - now.day) * follow;
    now.horizon += (want.horizon - now.horizon) * follow;
    if (Math.abs(want.day - now.day) < 0.002) now.day = want.day;
    if (Math.abs(want.horizon - now.horizon) < 0.0004) now.horizon = want.horizon;
    mixColours();
    const slow = calm ? 1 : 1 - Math.exp(-passed * 2.4);
    const moving = now.day !== want.day;
    const colours = settleColours(moving ? 1 : Math.min(1, slow * 2));
    const aim = view.scene.cover;
    cover += (aim - cover) * slow;
    if (Math.abs(aim - cover) < 0.003) cover = aim;
    const falls = view.scene.falls && !calm ? 1 : 0;
    fallen += (falls - fallen) * slow;
    if (Math.abs(falls - fallen) < 0.01) fallen = falls;
    if (!calm) clock += passed;
    // The wind drops, and the sea goes still. That is what the name means.
    wind = calm ? 0 : wind * Math.exp(-passed * 0.62);
    for (const r of rings) r[2] += passed;
    while (rings[0] && rings[0][2] > 4.5) rings.shift();
    paint();
    fall();
    if (calm && !colours) return;
    const sea = now.horizon < 1;
    const busy =
      sea || colours || fallen > 0 || moving || cover !== aim || now.horizon !== want.horizon;
    if (busy) frame = requestAnimationFrame(step);
    // Stars and high cloud are slow. A few pictures a second are plenty.
    else timer = setTimeout(wake, 90);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  function wake() {
    clearTimeout(timer);
    if (!frame && !document.hidden && width) frame = requestAnimationFrame(step);
  }

  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    program = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    prepare();
    wake();
  });
  prepare();
  mixColours();
  new ResizeObserver(resize).observe(root);
  document.addEventListener("visibilitychange", () => {
    last = 0;
    wake();
  });

  return {
    show: (next) => {
      want = next;
      wake();
    },
    touch: (x, y, strength) => {
      if (still() || y < now.horizon * height + 4) return;
      const near = rings.at(-1);
      if (near && near[2] < 0.35 && Math.hypot(near[0] - x, (near[1] - y) * 3) < 46) return;
      rings.push([x, y, 0, strength]);
      if (rings.length > RINGS) rings.shift();
      wake();
    },
  };
}

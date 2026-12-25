/**
 * Rain and snow. Every drop and flake is a small painted stroke whose place follows from
 * the time alone, so the graphics card does all of it, a still picture is one frame, and
 * the processor only says what time it is, thirty times a second.
 */
import { rgb } from "../../lib/colour";

export interface Fall {
  kind: "rain" | "snow";
  /** 0 to 1. */
  amount: number;
  /** Metres a second. */
  wind: number;
  color: string;
  alpha: number;
  /** How much of it is left behind the words, which are at the lower left. */
  hush: number;
}

const VERTEX = `#version 300 es
in vec2 corner;
in vec4 seed;
uniform vec2 size;
uniform float time, wind, rain, hush;
uniform vec4 words;
out vec2 at;
out float strength;
out float turn;
const float TAU = 6.2831853;
float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
void main() {
  // Three depths. The far ones are many, small and slow.
  float layer = seed.z < 0.55 ? 0.0 : seed.z < 0.86 ? 0.5 : 1.0;
  float depth = clamp(layer + (seed.w - 0.5) * 0.3, 0.0, 1.0);
  vec2 centre;
  vec2 place;
  if (rain > 0.5) {
    float slant = clamp(0.07 + wind * 0.022, 0.07, 0.5);
    float length = mix(13.0, 44.0, depth) * mix(0.75, 1.25, seed.w);
    float speed = mix(430.0, 900.0, depth);
    float span = size.y + length * 2.0;
    float way = seed.y * span + time * speed;
    float y = mod(way, span) - length;
    float x = fract(seed.x + hash(floor(way / span) + seed.w * 91.0)) * (size.x + slant * size.y)
      - slant * size.y + slant * y;
    vec2 along = normalize(vec2(slant, 1.0));
    vec2 across = vec2(along.y, -along.x);
    centre = vec2(x, y);
    place = centre + along * corner.y * length * 0.5 + across * corner.x * mix(0.65, 1.15, depth);
    strength = mix(0.42, 1.0, depth) * mix(0.6, 1.0, seed.w);
    // It comes in curtains.
    strength *= 0.72 + 0.28 * sin(x * 0.0052 + time * 0.31 + sin(x * 0.0017 - time * 0.13) * 2.0);
  } else {
    float radius = mix(1.0, 3.5, depth * depth) * mix(0.8, 1.25, seed.w);
    float speed = mix(13.0, 40.0, depth) * mix(0.85, 1.2, seed.w);
    float span = size.y + 16.0;
    float way = seed.y * span + time * speed;
    float y = mod(way, span) - 8.0;
    float sway = sin(time * mix(0.35, 0.7, seed.w) + seed.x * 40.0) * mix(5.0, 17.0, depth)
      + sin(time * 0.17 + y * 0.011 + seed.y * 9.0) * 12.0;
    float gone = time * wind * mix(2.2, 6.0, depth);
    float x = mod(fract(seed.x + hash(floor(way / span) + seed.w * 91.0)) * (size.x + 40.0) + gone,
      size.x + 40.0) - 20.0 + sway;
    centre = vec2(x, y);
    place = centre + corner * (radius + 1.0);
    strength = mix(0.55, 0.92, seed.w) * mix(0.85, 1.0, depth);
  }
  // It melts into the haze low in the sky, and is quieter behind the words.
  strength *= 1.0 - smoothstep(0.8, 1.0, centre.y / size.y);
  vec2 off = max(max(words.xy - centre, centre - words.zw), 0.0) / 90.0;
  strength *= mix(hush, 1.0, smoothstep(0.0, 1.0, length(off)));
  at = corner;
  turn = seed.w * TAU;
  gl_Position = vec4(place / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
in float strength;
in float turn;
uniform float rain;
uniform vec4 color;
out vec4 shown;
void main() {
  float a;
  if (rain > 0.5) {
    // A stroke: thin where the brush lands, full towards its end.
    a = smoothstep(-1.0, 0.35, at.y) * (1.0 - smoothstep(0.8, 1.0, at.y)) * (1.0 - at.x * at.x);
  } else {
    // A dab, never quite round.
    float angle = atan(at.y, at.x);
    float edge = 0.88 + 0.07 * sin(angle * 2.0 + turn) + 0.04 * sin(angle * 3.0 - turn * 2.0);
    a = 1.0 - smoothstep(edge - 0.6, edge, length(at));
  }
  a *= strength * color.a;
  shown = vec4(color.rgb * a, a);
}`;

const MOST = 900;
/** How many a sky of 1280 by 460 pixels holds at most. */
const FULL = { rain: 560, snow: 360 };

function program(gl: WebGL2RenderingContext): WebGLProgram | null {
  const made = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  if (gl.getProgramParameter(made, gl.LINK_STATUS)) return made;
  console.warn("The sky's rain and snow cannot be drawn.", gl.getProgramInfoLog(made));
  return null;
}

export interface Falling {
  /** False where moving pictures would be drawn by the processor. */
  cheap: boolean;
  size: (width: number, height: number, words: readonly [number, number, number, number]) => void;
  draw: (fall: Fall, seconds: number) => void;
  clear: () => void;
  end: () => void;
}

/** Null where there is no way to draw it. The sky is then without. */
export function createFalling(canvas: HTMLCanvasElement): Falling | null {
  const wanted: WebGLContextAttributes = {
    ...{ alpha: true, antialias: false, depth: false, stencil: false },
    ...{ premultipliedAlpha: true, powerPreference: "low-power" },
  };
  let cheap = true;
  let gl = canvas.getContext("webgl2", { ...wanted, failIfMajorPerformanceCaveat: true });
  if (!gl) {
    cheap = false;
    gl = canvas.getContext("webgl2", wanted);
  }
  if (!gl) return null;
  const draws = gl;
  let made: WebGLProgram | null = null;
  let at: Record<string, WebGLUniformLocation | null> = {};
  const seeds = new Float32Array(MOST * 4);
  let s = 7919;
  for (let i = 0; i < seeds.length; i += 1) {
    s = (s * 48_271) % 2_147_483_647;
    seeds[i] = s / 2_147_483_647;
  }

  const prepare = () => {
    made = program(draws);
    if (!made) return;
    draws.useProgram(made);
    const attribute = (name: string, data: Float32Array, width: number, each: number) => {
      draws.bindBuffer(draws.ARRAY_BUFFER, draws.createBuffer());
      draws.bufferData(draws.ARRAY_BUFFER, data, draws.STATIC_DRAW);
      const where = draws.getAttribLocation(made as WebGLProgram, name);
      draws.enableVertexAttribArray(where);
      draws.vertexAttribPointer(where, width, draws.FLOAT, false, 0, 0);
      draws.vertexAttribDivisor(where, each);
    };
    attribute("corner", new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2, 0);
    attribute("seed", seeds, 4, 1);
    at = Object.fromEntries(
      ["size", "time", "wind", "rain", "hush", "words", "color"].map((name) => [
        name,
        draws.getUniformLocation(made as WebGLProgram, name),
      ]),
    );
    draws.enable(draws.BLEND);
    draws.blendFunc(draws.ONE, draws.ONE_MINUS_SRC_ALPHA);
  };
  prepare();
  // The graphics card can be reset under a running program.
  const lost = (e: Event) => {
    e.preventDefault();
    made = null;
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", prepare);

  let [width, height] = [0, 0];
  let words: readonly number[] = [0, 0, 0, 0];
  const clear = () => {
    draws.clearColor(0, 0, 0, 0);
    draws.clear(draws.COLOR_BUFFER_BIT);
  };
  return {
    cheap,
    size: (w, h, quiet) => {
      [width, height, words] = [w, h, quiet];
      // Beyond this, more pixels cannot be seen in something this soft.
      const scale = Math.min(1.5, devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      draws.viewport(0, 0, canvas.width, canvas.height);
    },
    clear,
    draw: (fall, seconds) => {
      if (!made || !width || !height) return;
      clear();
      const [r, g, b] = rgb(fall.color);
      draws.uniform2f(at.size ?? null, width, height);
      draws.uniform1f(at.time ?? null, seconds);
      draws.uniform1f(at.wind ?? null, fall.wind);
      draws.uniform1f(at.rain ?? null, fall.kind === "rain" ? 1 : 0);
      draws.uniform1f(at.hush ?? null, fall.hush);
      draws.uniform4f(at.words ?? null, ...(words as [number, number, number, number]));
      draws.uniform4f(at.color ?? null, r / 255, g / 255, b / 255, fall.alpha);
      const room = (width * height) / (1280 * 460);
      const many = Math.min(MOST, Math.round(FULL[fall.kind] * fall.amount * room));
      draws.drawArraysInstanced(draws.TRIANGLE_STRIP, 0, 4, many);
    },
    end: () => {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", prepare);
      draws.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

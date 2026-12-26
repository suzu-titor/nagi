/** The sky and the sea under it, as one picture the graphics card paints. */

export const VERTEX = `#version 300 es
in vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }`;

export const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;        // of the window, in its own pixels
uniform float scale;      // real pixels to one of those
uniform float horizon;    // where the sea begins, from the top. Below the window: no sea
uniform float time;
uniform float wind;       // 0 is a still sea, 1 a rough one
uniform vec3 sky[5];
uniform vec4 glow;
uniform float cover, stars, moon, dim;
uniform vec4 bank;        // left, top, width, height
uniform vec4 moonAt;      // centre, radius
uniform vec2 deckSize;    // width, height
uniform float drift;
uniform sampler2D bankMap, deckMap, colours, moonMap;
uniform vec4 rings[8];    // place, age, strength
out vec4 shown;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}

vec3 wash(float t) {
  if (t < 0.42) return mix(sky[0], sky[1], t / 0.42);
  if (t < 0.74) return mix(sky[1], sky[2], (t - 0.42) / 0.32);
  if (t < 0.9) return mix(sky[2], sky[3], (t - 0.74) / 0.16);
  return mix(sky[3], sky[4], min(1.0, (t - 0.9) / 0.1));
}

float starlight(vec2 p) {
  const float CELL = 74.0;
  vec2 cell = floor(p / CELL);
  float luck = hash(cell);
  if (luck > 0.62) return 0.0;
  vec2 at = (cell + 0.12 + 0.76 * vec2(hash(cell + 7.3), hash(cell + 19.1))) * CELL;
  float bright = pow(hash(cell + 3.7), 4.0);
  float size = 0.55 + bright * 1.05;
  float blink = 0.82 + 0.18 * sin(time * (0.5 + 1.3 * luck) + luck * 90.0);
  return (1.0 - smoothstep(size - 0.4, size + 0.7, distance(p, at))) * (0.3 + 0.7 * bright) * blink;
}

/** The last number says whether the moon itself is there. In the water it is only a road of light. */
vec3 heaven(vec2 p, float face) {
  float t = clamp(p.y / horizon, 0.0, 1.0);
  vec3 c = wash(t);
  if (stars > 0.0) {
    // None among the words, where one would pass for a full stop.
    vec2 side = p / size;
    float clear = size.x > 960.0
      ? max(smoothstep(0.42, 0.56, side.x), 1.0 - smoothstep(0.1, 0.2, side.y))
      : max(smoothstep(0.8, 0.9, side.y), 1.0 - smoothstep(0.1, 0.18, side.y));
    c += vec3(0.95, 0.96, 1.0) * starlight(p) * stars * clear * (1.0 - 0.85 * t);
  }
  if (moon > 0.0) {
    vec2 off = (p - moonAt.xy) / moonAt.z;
    float far = length(off);
    c = mix(c, vec3(0.78, 0.82, 0.93), (0.2 * exp(-far * 0.42) + 0.07 * exp(-far * 0.12)) * moon);
    if (far < 1.05) {
      vec4 disc = texture(moonMap, off * 0.5 + 0.5);
      c = mix(c, disc.rgb, disc.a * moon * face);
    }
  }
  vec2 low = vec2((p.x / size.x - 0.86) / 0.62, (t - 0.96) / 0.7);
  c = mix(c, glow.rgb, glow.a * (1.0 - smoothstep(0.0, 0.72, length(low))));
  if (cover > 0.0) {
    vec2 at = vec2((p.x + drift) / deckSize.x, p.y / deckSize.y);
    if (at.y < 1.0) {
      vec2 m = texture(deckMap, at).rg;
      float from = 0.78 - 0.98 * cover;
      float a = smoothstep(from, from + 0.3, m.g) * smoothstep(0.05, 0.3, cover);
      a *= 1.0 - smoothstep(0.62, 0.98, at.y);
      c = mix(c, texture(colours, vec2(m.r * 0.996 + 0.002, 0.75)).rgb, a);
    }
  }
  vec2 at = (p - bank.xy) / bank.zw;
  if (at.x > 0.0 && at.x < 1.0 && at.y > 0.0 && at.y < 1.0) {
    vec2 m = texture(bankMap, at).rg;
    c = mix(c, texture(colours, vec2(m.r * 0.996 + 0.002, 0.25)).rgb, m.g * dim);
  }
  return c;
}

/** Which way the water leans at a place on the surface. */
vec2 lean(vec2 p, float depth) {
  // The far water is seen from the side, so its waves lie close together.
  float away = 1.0 / (depth + 0.045);
  vec2 g = vec2((p.x - size.x * 0.5) * away * 0.0042, away * 5.2);
  float a = noise(g * vec2(0.55, 1.6) + vec2(time * 0.10, time * 0.42)) - 0.5;
  float b = noise(g * vec2(1.7, 4.1) - vec2(time * 0.22, time * 0.63)) - 0.5;
  float c = noise(g * vec2(4.6, 9.0) + vec2(time * 0.5, time * 1.1)) - 0.5;
  vec2 n = vec2(a * 0.5 + b * 0.35 + c * wind * 0.6, a + b * 0.75 + c * wind * 1.3);
  return n * mix(0.18, 1.75, wind);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, 0.0) / scale;
  p.y = size.y - gl_FragCoord.y / scale;
  vec3 c;
  if (p.y < horizon) {
    c = heaven(p, 1.0);
    // Light left over the edge of the sea at night, so that there is an edge.
    c += vec3(0.075, 0.1, 0.15) * moon * exp((p.y - horizon) / (size.y * 0.075));
  } else {
    float down = p.y - horizon;
    float depth = down / max(120.0, size.y * 0.3);
    vec2 n = lean(p, depth);
    float touched = 0.0;
    for (int i = 0; i < 8; i++) {
      if (rings[i].w <= 0.0) continue;
      vec2 off = (p - rings[i].xy) * vec2(1.0, 3.4);
      float far = length(off);
      float edge = far - rings[i].z * 105.0;
      float wave = sin(edge * 0.17) * exp(-abs(edge) * 0.035) * rings[i].w * exp(-rings[i].z * 1.15);
      n += off / max(far, 6.0) * wave * 1.5;
      touched += wave;
    }
    float reach = 16.0 + down * 0.42;
    vec2 at = vec2(p.x + n.x * reach * 0.9, horizon - down * 1.55 - 2.0 - n.y * reach * 1.7);
    at.y = min(at.y, horizon - 1.0);
    vec3 far = heaven(at, 0.0);
    vec3 near = heaven(vec2(at.x + n.x * 9.0, min(horizon - 1.0, at.y - 10.0 - reach * 0.6)), 0.0);
    c = mix(far, near, 0.42);
    // Looking down into it, less of the sky comes back.
    vec3 under = mix(mix(sky[0], sky[2], 0.3) * vec3(0.9, 0.9, 0.97), sky[1], moon);
    c = mix(c, under, clamp(0.1 + 0.36 * depth + n.y * 0.16, 0.0, 0.62));
    c += touched * 0.05;
    if (moon > 0.0) {
      // The moon's road over the water, broken by every small wave.
      float broad = 10.0 + down * (0.2 + 0.5 * wind);
      float road = exp(-pow((p.x - moonAt.x + n.x * 26.0) / broad, 2.0));
      vec2 g = vec2((p.x - moonAt.x) / (7.0 + down * 0.16), 26.0 / (depth + 0.07));
      float spark = smoothstep(0.46, 0.8, noise(g + vec2(time * 0.22, time * 0.75)));
      float open = 1.0 - 0.8 * cover;
      c += vec3(0.93, 0.92, 0.86) * moon * open * road * (0.1 + 0.62 * spark) * exp(-depth * 1.5);
    }
    // A thin breath of haze where the sea meets the sky.
    c = mix(c, heaven(vec2(p.x, horizon - 2.0), 0.0), exp(-down * 0.12) * mix(0.72, 0.2, moon));
  }
  // Grain keeps the long gradients from showing steps.
  c += (hash(gl_FragCoord.xy) - 0.5) * 0.012;
  shown = vec4(c, 1.0);
}`;

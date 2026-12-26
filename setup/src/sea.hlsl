// The sky and the sea under it. The same picture as on Nagi's website (site/shader.ts), with a
// line of light along the horizon for how far the installing has come.

cbuffer Moment : register(b0) {
  float2 size;       // of the window, in its own pixels
  float scale;       // real pixels to one of those
  float horizon;     // where the sea begins, from the top
  float time;
  float wind;        // 0 is a still sea, 1 a rough one
  float stars;
  float moon;
  float4 sky[5];
  float4 glow;
  float4 bank;       // left, top, width, height
  float4 moonAt;     // centre, radius, which size of the cloud's picture to read
  float4 light;      // how far the line has come, how bright, where a lone gleam is, how bright
  float4 rings[8];   // place, age, strength
};
Texture2D bankMap : register(t0);
Texture2D colours : register(t1);
Texture2D moonMap : register(t2);
SamplerState soft : register(s0);

float4 corners(uint i : SV_VertexID) : SV_Position {
  return float4(i == 2 ? 3 : -1, i == 1 ? 3 : -1, 0, 1);
}

float hash(float2 p) { return frac(sin(dot(p, float2(127.1, 311.7))) * 43758.5453); }

float noise(float2 p) {
  float2 i = floor(p), f = frac(p);
  f = f * f * (3 - 2 * f);
  return lerp(lerp(hash(i), hash(i + float2(1, 0)), f.x),
              lerp(hash(i + float2(0, 1)), hash(i + 1), f.x), f.y);
}

float3 wash(float t) {
  if (t < 0.42) return lerp(sky[0].rgb, sky[1].rgb, t / 0.42);
  if (t < 0.74) return lerp(sky[1].rgb, sky[2].rgb, (t - 0.42) / 0.32);
  if (t < 0.9) return lerp(sky[2].rgb, sky[3].rgb, (t - 0.74) / 0.16);
  return lerp(sky[3].rgb, sky[4].rgb, min(1, (t - 0.9) / 0.1));
}

float starlight(float2 p) {
  const float CELL = 62;
  float2 cell = floor(p / CELL);
  float luck = hash(cell);
  if (luck > 0.66) return 0;
  float2 at = (cell + 0.12 + 0.76 * float2(hash(cell + 7.3), hash(cell + 19.1))) * CELL;
  float bright = pow(hash(cell + 3.7), 4);
  float wide = 0.5 + bright * 0.95;
  float blink = 0.82 + 0.18 * sin(time * (0.5 + 1.3 * luck) + luck * 90);
  return (1 - smoothstep(wide - 0.4, wide + 0.7, distance(p, at))) * (0.3 + 0.7 * bright) * blink;
}

// The last number says whether the moon itself is there. In the water it is only a road of light.
float3 heaven(float2 p, float face) {
  float t = saturate(p.y / horizon);
  float3 c = wash(t);
  // None among the words, where one would pass for a full stop.
  float open = max(smoothstep(0.52, 0.6, p.x / size.x), 1 - smoothstep(0.24, 0.32, p.y / size.y));
  open *= max(smoothstep(0.12, 0.17, p.x / size.x), smoothstep(0.12, 0.16, p.y / size.y));
  c += float3(0.95, 0.96, 1) * starlight(p) * stars * open * (1 - 0.85 * t);

  float2 off = (p - moonAt.xy) / moonAt.z;
  float far = length(off);
  c = lerp(c, float3(0.78, 0.82, 0.93), (0.2 * exp(-far * 0.42) + 0.07 * exp(-far * 0.12)) * moon);
  float4 disc = moonMap.SampleLevel(soft, off * 0.45 + 0.5, 1); // sky.rs leaves a rim around it
  if (far < 1.1) c = lerp(c, disc.rgb, disc.a * moon * face);

  float2 low = float2((p.x / size.x - 0.86) / 0.62, (t - 0.96) / 0.7);
  c = lerp(c, glow.rgb, glow.a * (1 - smoothstep(0, 0.72, length(low))));

  float2 at = (p - bank.xy) / bank.zw;
  float2 m = bankMap.SampleLevel(soft, at, moonAt.w).rg;
  float3 cloud = colours.SampleLevel(soft, float2(m.r * 0.996 + 0.002, 0.5), 0).rgb;
  if (all(at > 0) && all(at < 1)) c = lerp(c, cloud, m.g);
  return c;
}

// Which way the water leans at a place on the surface.
float2 lean(float2 p, float depth) {
  // The far water is seen from the side, so its waves lie close together.
  float away = 1 / (depth + 0.045);
  float2 g = float2((p.x - size.x * 0.5) * away * 0.0056, away * 5.2);
  float a = noise(g * float2(0.55, 1.6) + float2(time * 0.10, time * 0.42)) - 0.5;
  float b = noise(g * float2(1.7, 4.1) - float2(time * 0.22, time * 0.63)) - 0.5;
  float c = noise(g * float2(4.6, 9.0) + float2(time * 0.5, time * 1.1)) - 0.5;
  float2 n = float2(a * 0.5 + b * 0.35 + c * wind * 0.6, a + b * 0.75 + c * wind * 1.3);
  return n * lerp(0.12, 1.75, wind);
}

float4 paint(float4 place : SV_Position) : SV_Target {
  float2 p = place.xy / scale;
  float3 c;
  float down = p.y - horizon;
  if (down < 0) {
    c = heaven(p, 1);
    // Light left over the edge of the sea at night, so that there is an edge.
    c += float3(0.075, 0.1, 0.15) * moon * exp(down / (size.y * 0.075));
  } else {
    float depth = down / max(120, size.y * 0.3);
    float2 n = lean(p, depth);
    float touched = 0;
    [unroll] for (int i = 0; i < 8; i++) {
      float2 off = (p - rings[i].xy) * float2(1, 3.4);
      float far = length(off);
      float edge = far - rings[i].z * 105;
      float wave = sin(edge * 0.17) * exp(-abs(edge) * 0.035) * rings[i].w * exp(-rings[i].z * 1.15);
      n += off / max(far, 6) * wave * 1.5;
      touched += wave;
    }
    float reach = 14 + down * 0.42;
    float2 at = float2(p.x + n.x * reach * 0.9, horizon - down * 1.55 - 2 - n.y * reach * 1.7);
    at.y = min(at.y, horizon - 1);
    float3 far = heaven(at, 0);
    float3 near = heaven(float2(at.x + n.x * 9, min(horizon - 1, at.y - 10 - reach * 0.6)), 0);
    c = lerp(far, near, 0.42);
    // Looking down into it, less of the sky comes back.
    float3 under = lerp(lerp(sky[0].rgb, sky[2].rgb, 0.3) * float3(0.9, 0.9, 0.97), sky[1].rgb, moon);
    c = lerp(c, under, clamp(0.1 + 0.36 * depth + n.y * 0.16, 0, 0.62));
    c += touched * 0.05;
    // The moon's road over the water, broken by every small wave.
    float broad = 9 + down * (0.2 + 0.5 * wind);
    float road = exp(-pow((p.x - moonAt.x + n.x * 26) / broad, 2));
    float2 g = float2((p.x - moonAt.x) / (7 + down * 0.16), 26 / (depth + 0.07));
    float spark = smoothstep(0.46, 0.8, noise(g + float2(time * 0.22, time * 0.75)));
    c += float3(0.93, 0.92, 0.86) * moon * road * (0.1 + 0.62 * spark) * exp(-depth * 1.5);
    // A thin breath of haze where the sea meets the sky.
    c = lerp(c, heaven(float2(p.x, horizon - 2), 0), exp(-down * 0.12) * lerp(0.72, 0.2, moon));
    // The line of light, come back from the water in pieces.
    float lit = 1 - smoothstep(light.x - 70, light.x + 6, p.x + n.x * 30);
    float broken = smoothstep(0.36, 0.8, noise(float2(p.x * 0.035, 22 / (depth + 0.05)) + time * float2(0.1, 0.6)));
    c += float3(1, 0.8, 0.62) * light.y * lit * (0.42 * exp(-down * 0.11) + 0.3 * broken * exp(-down * 0.028));
  }
  // It is thin and white at the edge itself, and warm around it.
  float from = 1 - smoothstep(light.x - 46, light.x, p.x);
  float head = exp(-abs(p.x - light.x) / 22);
  float thin = exp(-down * down * 1.1);
  float round = exp(-abs(down) * 0.17);
  c += light.y * (float3(1, 0.93, 0.85) * thin * (0.85 * from + 0.5 * head)
                + float3(1, 0.72, 0.55) * round * (0.2 * from + 0.36 * head));
  // One gleam that wanders, for waiting with no end known.
  float lone = exp(-pow((p.x - light.z) / 90, 2)) * light.w;
  c += lone * (float3(1, 0.93, 0.85) * thin * 0.8 + float3(1, 0.72, 0.55) * round * 0.24);
  // Grain keeps the long gradients from showing steps.
  c += (hash(place.xy) - 0.5) * 0.012;
  return float4(c, 1);
}

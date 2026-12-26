//! What the sky looks like at each moment between night and dawn.

use crate::colours::{DARK, LIGHT};

/// One moment of the way, as art/colours.mjs writes it down.
pub struct Hour {
    /// Whether the words on it are light ones.
    pub dark: bool,
    /// From the top down, and then what it eases into.
    pub sky: [u32; 5],
    /// The cloud, from its shadow to its lit edge.
    pub cloud: [u32; 6],
    pub glow: u32,
    pub warmth: f32,
    pub stars: f32,
    pub moon: f32,
}

pub struct Sky {
    pub dark: bool,
    pub sky: [[f32; 4]; 5],
    pub glow: [f32; 4],
    pub stars: f32,
    pub moon: f32,
    /// The cloud's colour for each of 256 shades, four bytes each.
    pub cloud: Vec<u8>,
}

/// Where the cloud's colours sit, from its shadow to its lit edge. As in palette.ts.
const SHADES: [f32; 6] = [0.0, 0.25, 0.45, 0.62, 0.8, 1.0];

fn parts(colour: u32) -> [f32; 3] {
    [16, 8, 0].map(|by| (colour >> by & 255) as f32 / 255.0)
}

fn mix(a: u32, b: u32, by: f32) -> [f32; 3] {
    let (a, b) = (parts(a), parts(b));
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * by)
}

fn with([r, g, b]: [f32; 3], a: f32) -> [f32; 4] {
    [r, g, b, a]
}

/// `dawn` goes from 0, the night, to 1, the sky that Nagi's welcome opens with.
pub fn at(dawn: f32, dark_windows: bool) -> Sky {
    let hours: &[Hour] = if dark_windows { &DARK } else { &LIGHT };
    let way = dawn.clamp(0.0, 1.0) * (hours.len() - 1) as f32;
    let first = (way as usize).min(hours.len() - 2);
    let by = way - first as f32;
    let (a, b) = (&hours[first], &hours[first + 1]);
    let one = |x: f32, y: f32| x + (y - x) * by;

    let stops: [_; 6] = std::array::from_fn(|i| mix(a.cloud[i], b.cloud[i], by));
    let mut cloud = Vec::with_capacity(256 * 4);
    for shade in 0..256 {
        let shade = shade as f32 / 255.0;
        let i = (1..5).find(|i| SHADES[*i] >= shade).unwrap_or(5);
        let by = (shade - SHADES[i - 1]) / (SHADES[i] - SHADES[i - 1]);
        for c in 0..3 {
            let v = stops[i - 1][c] + (stops[i][c] - stops[i - 1][c]) * by;
            cloud.push((v * 255.0).round() as u8);
        }
        cloud.push(255);
    }
    Sky {
        dark: if by < 0.5 { a.dark } else { b.dark },
        sky: std::array::from_fn(|i| with(mix(a.sky[i], b.sky[i], by), 1.0)),
        glow: with(mix(a.glow, b.glow, by), one(a.warmth, b.warmth)),
        stars: one(a.stars, b.stars),
        moon: one(a.moon, b.moon),
        cloud,
    }
}

/// The moon's dark plains: place, size and depth. As in heavens.ts.
const SEAS: [[f32; 4]; 7] = [
    [-0.36, -0.42, 0.3, 0.8],
    [0.18, -0.4, 0.22, 0.75],
    [0.38, -0.08, 0.25, 0.8],
    [-0.5, 0.02, 0.36, 0.7],
    [-0.22, 0.4, 0.24, 0.6],
    [0.6, 0.18, 0.15, 0.55],
    [0.68, -0.3, 0.11, 0.7],
];

/// How much of the moon's picture the moon fills. The rest keeps its edge soft when it is small.
const FULL: f32 = 0.9;

/// A moon two nights before it is full, `wide` pixels across, in red, green, blue and alpha.
pub fn moon(wide: u32) -> Vec<u8> {
    let (sx, sz) = (0.40_f32, 0.92_f32);
    let (lean_y, lean_x) = (-0.35_f32).sin_cos();
    let half = wide as f32 / 2.0;
    let r = half * FULL;
    let mut out = Vec::with_capacity((wide * wide * 4) as usize);
    for y in 0..wide {
        for x in 0..wide {
            let (px, py) = ((x as f32 + 0.5 - half) / r, (y as f32 + 0.5 - half) / r);
            let edge = ((1.0 - px.hypot(py)) * r + 0.5).clamp(0.0, 1.0);
            let (mx, my) = (px * lean_x + py * lean_y, -px * lean_y + py * lean_x);
            let mz = (1.0 - mx * mx - my * my).max(0.0).sqrt();
            let lit = ((mx * sx + mz * sz) * 5.0 + 0.12).clamp(0.0, 1.0);
            let mut face = 1.0;
            for [cx, cy, size, depth] in SEAS {
                let near =
                    (mx - cx).hypot((my - cy) * 1.1) / size + (mx * 19.0 + my * 13.0).sin() * 0.09;
                face -= 0.17 * depth * ((1.05 - near) * 2.6).clamp(0.0, 1.0);
            }
            // The colour goes on past the edge, so that none of another shows there.
            for v in [247.0 * face, 243.0 * face, 222.0 * face + 8.0] {
                out.push(v as u8);
            }
            out.push((255.0 * edge * (0.2 + 0.8 * lit)) as u8);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn night_becomes_the_dawn_the_welcome_opens_with() {
        for dark_windows in [false, true] {
            let (night, dawn) = (at(0.0, dark_windows), at(1.0, dark_windows));
            assert!(night.dark && night.stars > 0.9 && night.moon > 0.9);
            assert_eq!(dawn.dark, dark_windows);
            assert!(dawn.sky[0][2] > night.sky[0][2]);
            // The words change over once and never back.
            let inks: Vec<_> = (0..=50)
                .map(|i| at(i as f32 / 50.0, dark_windows).dark)
                .collect();
            assert!(inks.is_sorted_by(|a, b| a >= b));
        }
    }

    #[test]
    fn the_cloud_has_a_colour_for_every_shade() {
        let sky = at(0.5, false);
        assert_eq!(sky.cloud.len(), 1024);
        let lit = |i: usize| {
            sky.cloud[i * 4..][..3]
                .iter()
                .map(|v| *v as u32)
                .sum::<u32>()
        };
        assert!((1..256).all(|i| lit(i) + 3 >= lit(i - 1)));
    }
}

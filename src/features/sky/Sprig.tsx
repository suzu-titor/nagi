/**
 * A sprig of pine with three berries, beside the greeting while a Christmas theme is worn:
 * the ornament a printer sets at the end of a line.
 */

/** Needles in pairs along the stem, drawn as the hand does: long in the middle, short at the tip. */
const NEEDLES = Array.from({ length: 15 }, (_, i) => {
  const t = i / 14;
  // The stem bows upwards a little.
  const [x, y] = [14 + 92 * t, 46 - 15 * t - 13 * Math.sin(t * Math.PI)];
  const long = 17 * (0.62 + 0.55 * Math.sin((0.18 + 0.8 * t) * Math.PI)) * (i % 2 ? 0.92 : 1.06);
  const lean = -0.42 + 0.5 * (t - 0.5);
  return [1, -1].map((side) => {
    const angle = lean + side * (0.74 + 0.1 * Math.sin(i * 2.4));
    const [dx, dy] = [Math.cos(angle) * long, Math.sin(angle) * long];
    const bend = side * 2.4;
    return `M${x.toFixed(1)} ${y.toFixed(1)}q${(dx * 0.5 - bend).toFixed(1)} ${(dy * 0.5 + 1).toFixed(1)} ${dx.toFixed(1)} ${dy.toFixed(1)}`;
  });
})
  .flat()
  .join("");

export function Sprig() {
  return (
    <svg class="sky-sprig" width="124" height="64" viewBox="0 0 124 64" aria-hidden="true">
      <path class="sky-stem" d="M4 50C24 42 40 27 62 24S98 28 110 30" />
      <path class="sky-needles" d={NEEDLES} />
      <g class="sky-berries">
        <circle cx="22" cy="47" r="4.6" />
        <circle cx="31.4" cy="50.4" r="4" />
        <circle cx="28" cy="41.4" r="3.6" />
      </g>
      <path class="sky-shine" d="M20 45.4a2 2 0 0 1 1.7-1.2M29.8 49a1.8 1.8 0 0 1 1.4-1" />
    </svg>
  );
}

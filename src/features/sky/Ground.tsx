/** Christmas only: the page becomes a snowfield, with one house on it that keeps a light on. */

/** A fir as a brush would leave it: five strokes to a side, narrowing upwards. */
const FIR =
  "M0-30C1.4-26.4 2.8-24.6 4.6-23 3.6-22.8 2.8-22.8 2-23 3.8-19.4 5.6-17.4 7.8-15.8 6.4-15.4 4.8-15.5 3.4-15.9" +
  " 5.6-11.6 7.8-9.2 10.6-7.4 8.4-6.8 6-7 4-7.6 6.2-4 8.6-2 11.6-.6 7.6.8 4 .8 1.4.4V3H-1.4V.4C-4 .8-7.6.8-11.6-.6" +
  "-8.6-2-6.2-4-4-7.6-6-7-8.4-6.8-10.6-7.4-7.8-9.2-5.6-11.6-3.4-15.9-4.8-15.5-6.4-15.4-7.8-15.8" +
  "-5.6-17.4-3.8-19.4-2-23-2.8-22.8-3.6-22.8-4.6-23-2.8-24.6-1.4-26.4 0-30Z";

const FIRS = [
  { x: 24, y: 63, size: 0.62 },
  { x: 41, y: 65, size: 0.9 },
  { x: 58, y: 66, size: 0.56 },
  { x: 142, y: 66, size: 0.74 },
  { x: 157, y: 65, size: 1.06 },
  { x: 176, y: 64, size: 0.66 },
] as const;

export function Ground(props: { lit: boolean; dark: boolean }) {
  return (
    <div
      class="sky-ground"
      data-lit={props.lit ? "" : undefined}
      data-tone={props.dark ? "dark" : "light"}
    >
      <svg class="sky-hill" viewBox="0 0 1440 90" preserveAspectRatio="none" aria-hidden="true">
        <path
          class="sky-far"
          d="M0 74C150 62 260 70 420 64 600 57 700 34 880 30 1060 26 1180 48 1290 40 1360 35 1410 26 1440 22V90H0Z"
        />
      </svg>
      <svg class="sky-house" width="200" height="90" viewBox="0 0 200 90" aria-hidden="true">
        <defs>
          <radialGradient id="sky-lamp">
            <stop offset="0" stop-color="#ffc56b" stop-opacity="0.75" />
            <stop offset="0.35" stop-color="#ffb04f" stop-opacity="0.26" />
            <stop offset="1" stop-color="#ffa23e" stop-opacity="0" />
          </radialGradient>
        </defs>
        {FIRS.map((f) => (
          <path class="sky-fir" d={FIR} transform={`translate(${f.x} ${f.y}) scale(${f.size})`} />
        ))}
        {/* The light falls out of the windows: around the house, and close to each pane. */}
        <circle class="sky-lamp" cx="102" cy="60" r="44" fill="url(#sky-lamp)" />
        <path class="sky-wall" d="M80 48H122V68H80Z" />
        <path class="sky-wall" d="M80 48 93 35 106 48Z" />
        <path class="sky-chimney" d="M110 30H115V40H110Z" />
        <path
          class="sky-roof"
          d="M92.4 32.6H120L128 48.6C122 50 114 49.4 106.4 49.2L93 36.4 80.6 49C79 49.4 77.4 49 76.4 48.4Z"
        />
        <circle class="sky-lamp" cx="93" cy="55" r="13" fill="url(#sky-lamp)" />
        <circle class="sky-lamp" cx="110.7" cy="56" r="13" fill="url(#sky-lamp)" />
        <path class="sky-pane" d="M89.6 51.4H96.4V59H89.6ZM108 53H113.4V59.4H108Z" />
        <path class="sky-bar" d="M93 51.4V59M89.6 55H96.4M110.7 53V59.4" />
      </svg>
      <svg class="sky-hill" viewBox="0 0 1440 90" preserveAspectRatio="none" aria-hidden="true">
        <path
          class="sky-near"
          d="M0 84C220 80 420 86 620 78 820 70 980 58 1140 60 1280 62 1380 70 1440 62V90H0Z"
        />
      </svg>
    </div>
  );
}

import type { Sky } from "../weather-words";

const CLOUD = "M7 18h9.5a3.5 3.5 0 0 0 .4-6.98 5 5 0 0 0-9.6-1.1A4.04 4.04 0 0 0 7 18z";
const SMALL = "M7.5 15h8.6a3 3 0 0 0 .3-6 4.5 4.5 0 0 0-8.7-1A3.5 3.5 0 0 0 7.5 15z";

const PATHS: Record<Sky, string> = {
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3 7 7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7",
  moon: "M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z",
  partly:
    "M8.5 9.5A3 3 0 1 1 13 7.3M8 2.8v1.4M3 7.5h1.4M4.4 3.9l1 1M9 20h8.5a3 3 0 0 0 .3-6 4.3 4.3 0 0 0-8.2-1A3.5 3.5 0 0 0 9 20z",
  cloud: CLOUD,
  fog: `${SMALL}M5 18.5h14M7.5 21.5h9`,
  rain: `${SMALL}M9 18l-1 3M13 18l-1 3M17 18l-1 3`,
  snow: `${SMALL}M8.5 19h.01M12 21h.01M15.5 19h.01M12 18h.01`,
  storm: `${SMALL}M12.5 16l-2 3.2h3l-2 3.3`,
};

export function SkyIcon(props: { sky: Sky; size?: number }) {
  return (
    <svg
      class="nt-sky"
      width={props.size ?? 24}
      height={props.size ?? 24}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={props.sky === "snow" ? 1.8 : 1.3}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[props.sky]} />
    </svg>
  );
}

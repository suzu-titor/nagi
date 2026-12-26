/**
 * One stroke set on a 16 px grid: round joins and open corners, bent about as much as
 * the buttons around them. Straight strokes sit on half pixels so they stay sharp at 100%.
 */
const PATHS = {
  stop: "M4 3.5h8a.5.5 0 0 1 .5.5v8a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z",
  microphone: "M5.5 4a2.5 2.5 0 0 1 5 0v3a2.5 2.5 0 0 1-5 0zM3 7a5 5 0 0 0 10 0M8 12v2.5",
  rail: "M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2zM6.5 2.5v11",
  back: "M9.8 3.5 5.3 8l4.5 4.5",
  forward: "M6.2 3.5 10.7 8l-4.5 4.5",
  reload: "M13 8a5 5 0 1 1-1.5-3.6L13 5.8M13 2.6v3.2H9.8",
  close: "m4 4 8 8M12 4l-8 8",
  plus: "M8 3.2v9.6M3.2 8h9.6",
  minus: "M3.2 8h9.6",
  fit: "M2.8 6V3.8a1 1 0 0 1 1-1H6M10 2.8h2.2a1 1 0 0 1 1 1V6M13.2 10v2.2a1 1 0 0 1-1 1H10M6 13.2H3.8a1 1 0 0 1-1-1V10",
  star: "m8 2.3 1.75 3.6 3.95.55-2.87 2.77.7 3.93L8 11.28l-3.53 1.87.7-3.93L2.3 6.45l3.95-.55z",
  split: "M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2zM8 2.5v11",
  notebook:
    "M4 2.5h7.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4zM4 2.5v11M2.5 5.5H5M2.5 8H5M2.5 10.5H5M7.5 6h2.6",
  agent:
    "M2.5 5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7.6l-3.1 2.4V11a2 2 0 0 1-2-2zM5.6 6h4.8M5.6 8.2h2.9",
  review:
    "M5.2 2.5h4.1l3.2 3.2v6.6a1.2 1.2 0 0 1-1.2 1.2H5.2A1.2 1.2 0 0 1 4 12.3V3.7a1.2 1.2 0 0 1 1.2-1.2zM6.4 7.2H10M8.2 5.4V9M6.4 11.2H10",
  terminal:
    "M2.5 4.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5zM5 6.3 7 8 5 9.7M8.4 10h2.6",
  more: "M3.6 8h.01M8 8h.01M12.4 8h.01",
  search: "M11.3 7a4.3 4.3 0 1 1-8.6 0 4.3 4.3 0 0 1 8.6 0ZM10.2 10.2l3.3 3.3",
  lock: "M5 7.2h6a1 1 0 0 1 1 1v3.6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8.2a1 1 0 0 1 1-1zM5.6 7.2V5.4a2.4 2.4 0 0 1 4.8 0v1.8",
  computer:
    "M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1zM6.2 13.5h3.6M8 11.7v1.8",
  folder: "M2.5 4.2a1 1 0 0 1 1-1h2.9l1.5 1.7h4.6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z",
  down: "m4.4 6.4 3.6 3.4 3.6-3.4",
  up: "m4.4 9.6 3.6-3.4 3.6 3.4",
  right: "m6.4 4.4 3.4 3.6-3.4 3.6",
  check: "m3.4 8.5 3 2.9 6.2-6.7",
  pin: "M5.8 2.5h4.4l-.5 4.1 2 2.2v1.1H4.3V8.8l2-2.2zM8 9.9v3.8",
  settings:
    "M2.5 5h5.2M11.3 5h2.2M2.5 11h2.2M8.3 11h5.2M11.3 5a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0ZM8.3 11a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0Z",
  browse:
    "M2.5 4.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5zM2.5 6h11",
  research:
    "M8 4.2C6.6 3.2 4.7 2.9 2.5 3v9c2.2-.1 4.1.2 5.5 1.2 1.4-1 3.3-1.3 5.5-1.2V3c-2.2-.1-4.1.2-5.5 1.2ZM8 4.2v9",
  build: "M5.4 4.4 2 8l3.4 3.6M10.6 4.4 14 8l-3.4 3.6",
  preview:
    "M2.5 4.5A1.5 1.5 0 0 1 4 3h8a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5zM6.7 5.9v4.2L10.2 8z",
  file: "M5.2 2.5h4.1l3.2 3.2v6.6a1.2 1.2 0 0 1-1.2 1.2H5.2A1.2 1.2 0 0 1 4 12.3V3.7a1.2 1.2 0 0 1 1.2-1.2zM9.3 2.7v2.2a.8.8 0 0 0 .8.8h2.2",
  sound: "M2.8 6.3v3.4h2.1L8 12.2V3.8L4.9 6.3zM10.2 6.2a2.6 2.6 0 0 1 0 3.6M11.9 4.5a5 5 0 0 1 0 7",
  muted: "M2.8 6.3v3.4h2.1L8 12.2V3.8L4.9 6.3zM10.4 6.3l3.4 3.4M13.8 6.3l-3.4 3.4",
  apps: "M2.8 3.8a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1zM9.2 3.8a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1zM2.8 10.2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1zM11.2 9v4.4M9 11.2h4.4",
  copy: "M6.4 5.5h5.7a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H6.4a1.2 1.2 0 0 1-1.2-1.2V6.7a1.2 1.2 0 0 1 1.2-1.2zM2.7 10V3.7a1.2 1.2 0 0 1 1.2-1.2h6",
  popout: "M7 3.5H4.5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V9M9.5 2.5h4v4M13.5 2.5 7.8 8.2",
  trash:
    "M3 4.6h10M6.3 4.4v-.7a.8.8 0 0 1 .8-.8h1.8a.8.8 0 0 1 .8.8v.7M4.3 4.8l.5 7.2a1.2 1.2 0 0 0 1.2 1.1h4a1.2 1.2 0 0 0 1.2-1.1l.5-7.2",
  edit: "m3 13 .6-2.8 7-7a1.2 1.2 0 0 1 1.7 0l.5.5a1.2 1.2 0 0 1 0 1.7l-7 7z",
  home: "M2.8 7.6 8 3l5.2 4.6M4.3 6.4v5.2a1.2 1.2 0 0 0 1.2 1.2h5a1.2 1.2 0 0 0 1.2-1.2V6.4",
  shield: "M8 2.3 3.4 4v3.8c0 2.8 1.9 4.9 4.6 5.9 2.7-1 4.6-3.1 4.6-5.9V4zM5.9 7.9l1.5 1.5 2.8-2.9",
  alert: "M8 2.8 2.3 12.9h11.4zM8 6.6v2.9M8 11.2h.01",
  download: "M8 2.6v7.6M4.9 7.3 8 10.4l3.1-3.1M3 13.3h10",
  /** Calm water, which is what "nagi" means. */
  calm: "M2.4 5.6c1.4-1.2 2.4-1.2 3.7 0s2.4 1.2 3.8 0 2.4-1.2 3.7 0M2.4 10.4c1.4-1.2 2.4-1.2 3.7 0s2.4 1.2 3.8 0 2.4-1.2 3.7 0",
  person:
    "M10.6 5.4a2.6 2.6 0 1 1-5.2 0 2.6 2.6 0 0 1 5.2 0ZM3.2 13.2c.5-2.3 2.3-3.5 4.8-3.5s4.3 1.2 4.8 3.5",
  history: "M13.6 8a5.6 5.6 0 1 1-11.2 0 5.6 5.6 0 0 1 11.2 0ZM8 4.8V8l2.2 1.4",
} as const;

export type IconName = keyof typeof PATHS;

/** Lines keep one weight on screen: a hair finer when small, a hair stronger when large. */
const weight = (size: number) => (size < 15 ? 1.25 : size > 17 ? 1.45 : 1.35);

export function Icon(props: { name: IconName; size?: number; filled?: boolean }) {
  const size = () => props.size ?? 16;
  return (
    <svg
      class="ui-icon"
      width={size()}
      height={size()}
      viewBox="0 0 16 16"
      fill={props.filled ? "currentColor" : "none"}
      stroke="currentColor"
      stroke-width={((props.name === "more" ? 2 : weight(size())) * 16) / size()}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[props.name]} />
    </svg>
  );
}

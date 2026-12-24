/** MOCK PANES. Made-up content for judging the shell on its own. Development only. */
import { For } from "solid-js";
import type { ShellPanes } from "../features/shell";
import { runtime, tabs } from "../lib/app-state";
import "./panes.css";

const CODE = `import { constituents, type Station } from "./stations";

const MINUTE = 60_000;

/** Height above chart datum, in metres. */
export function heightAt(station: Station, time: number): number {
  let height = station.meanLevel;
  for (const { speed, amplitude, phase } of constituents(station)) {
    const angle = speed * hoursSince(station.epoch, time) - phase;
    height += amplitude * Math.cos(angle);
  }
  return height;
}

/** Walks the curve a minute at a time and keeps the turning points. */
export function turningPoints(station: Station, from: number, to: number) {
  const points: { time: number; height: number }[] = [];
  let before = heightAt(station, from - MINUTE);
  let here = heightAt(station, from);
  for (let time = from; time < to; time += MINUTE) {
    const next = heightAt(station, time + MINUTE);
    if ((here - before) * (next - here) < 0) points.push({ time, height: here });
    before = here;
    here = next;
  }
  return points;
}`.split("\n");

function curve(width: number, height: number): string {
  const points = Array.from({ length: 97 }, (_, i) => {
    const t = i / 4;
    const y = Math.cos((t * 2 * Math.PI) / 12.42) + 0.34 * Math.cos((t * 2 * Math.PI) / 23.93 - 1);
    return `${((i / 96) * width).toFixed(1)},${(height / 2 - (y * height) / 3).toFixed(1)}`;
  });
  return `M${points.join("L")}`;
}

function Curve() {
  return (
    <svg class="mk-curve" viewBox="0 0 640 180" role="img" aria-label="A day of tide heights">
      <path d="M0 90H640" />
      <path d={curve(640, 180)} />
    </svg>
  );
}

function Browser(props: { tabId: string }) {
  const tab = () => tabs.find((t) => t.id === props.tabId);
  const title = () => runtime[props.tabId]?.title || tab()?.title;
  return (
    <div class="mk-page">
      <article>
        <h1>{title()}</h1>
        <p>
          The sea at any harbour rises and falls as a sum of simple waves. Each wave keeps its own
          pace, set by the moon, the sun and the turning of the earth, and each harbour gives those
          waves its own heights and delays.
        </p>
        <Curve />
        <p>
          To predict a tide, measure a harbour for long enough to separate the waves, then add them
          up again for the day you care about. Two dozen waves are enough for most ports.
        </p>
        <h2>What the tables leave out</h2>
        <p>
          Weather. A deep low can lift the water by half a metre, and a steady offshore wind can
          hold it down. Tables give the astronomical tide and nothing else.
        </p>
      </article>
      <small>Mock page with made-up content</small>
    </div>
  );
}

const NOTES = [
  [
    "Rounding high water times",
    "Round to the nearest minute, not down. The tables we compare against do the same.",
  ],
  ["Stations to test with", "One mixed, one diurnal, and one with a gap in its record."],
  ["Weather is separate", "Show the astronomical tide only, and say so beside the chart."],
];

const FILES = [
  "src",
  "  chart.ts",
  "  stations.ts",
  "  tide.ts",
  "test",
  "  tide.test.ts",
  "index.html",
  "package.json",
  "README.md",
];

export const mockPanes: ShellPanes = {
  browser: Browser,
  preview: () => (
    <div class="mk-page">
      <article>
        <h1>Today’s tide</h1>
        <Curve />
        <p>High water 06:12 and 18:37. Low water 00:01 and 12:24.</p>
      </article>
      <small>Mock preview with made-up content</small>
    </div>
  ),
  notebook: () => (
    <div class="mk-notes">
      <For each={NOTES}>
        {([title, body]) => (
          <article>
            <h3>{title}</h3>
            <p>{body}</p>
          </article>
        )}
      </For>
    </div>
  ),
  agent: () => (
    <div class="mk-agent">
      <div>
        <p class="mk-ask">Why does turningPoints miss a high water at midnight?</p>
        <p>
          The loop starts at <code>from</code>, so a turn in the first minute has no earlier point
          to compare with. Starting one minute sooner fixes it.
        </p>
      </div>
      <textarea aria-label="Message" placeholder="Ask about this project" />
    </div>
  ),
  review: () => <div class="mk-notes">No changes to review.</div>,
  files: () => (
    <ul class="mk-files">
      <For each={FILES}>
        {(f) => (
          <li
            data-current={f.trim() === "tide.ts" ? "" : undefined}
            style={{ "padding-left": f.startsWith(" ") ? "24px" : "8px" }}
          >
            {f.trim()}
          </li>
        )}
      </For>
    </ul>
  ),
  editor: () => (
    <div class="mk-editor">
      <For each={CODE}>
        {(line, i) => (
          <div>
            <span>{i() + 1}</span>
            <code>{line || " "}</code>
          </div>
        )}
      </For>
    </div>
  ),
  terminal: () => (
    <pre class="mk-terminal">
      {
        "PS C:\\Projects\\tide-tables> pnpm test\n\n  tide.test.ts  12 passed\n\nPS C:\\Projects\\tide-tables> "
      }
    </pre>
  ),
};

/** MOCK STICKY NOTES. Made-up notes for `pnpm dev:ui`. Development only. */
import type { Tint } from "../lib/commands/sticky";

export interface MadeUp {
  /** Which of the made-up projects. */
  project: 0 | 1;
  tint: Tint;
  pinned?: boolean;
  /** Hours ago. */
  ago: number;
  title: string;
  body: string;
  page?: [title: string, url: string];
}

export const NOTES: MadeUp[] = [
  {
    ...{ project: 0, tint: "straw", ago: 0.4 },
    title: "Ask the harbour office about the old gauge",
    body: "Moved in 1987, or so the plaque says. Does the record go on, or begin again?",
    page: ["Station data format", "https://data.example.net/stations/format"],
  },
  {
    ...{ project: 0, tint: "sage", pinned: true, ago: 52 },
    title: "Neap tide on the 9th",
    body: "Low water 11:42\nBring boots, the slip is weed all the way down",
  },
  {
    ...{ project: 0, tint: "rose", ago: 5 },
    title: "How tide predictions work",
    body: "> Two dozen waves are enough for most ports.\n\nSo the table needs no more than that. Show the rest as an aside?",
    page: ["How tide predictions work", "https://ocean.example.org/tides/predictions"],
  },
  {
    ...{ project: 1, tint: "lilac", ago: 20 },
    title: "Dimmer hums below 12 %",
    body: "Try a higher switching frequency first. If it still hums, it is the coil.",
  },
  {
    ...{ project: 0, tint: "plain", ago: 28 },
    title: "",
    body: "tabular figures, right aligned, minutes in a lighter grey",
    page: ["Canvas line charts, step by step", "https://charts.example.com/canvas/lines"],
  },
  {
    ...{ project: 0, tint: "clay", ago: 75 },
    title: "Words for the empty table",
    body: "“No station chosen yet.”\n“Pick a harbour and the week appears here.”\n\nThe second one says what to do. Use that.",
  },
  {
    ...{ project: 0, tint: "straw", ago: 130 },
    title: "Library book due on Thursday",
    body: "",
  },
];

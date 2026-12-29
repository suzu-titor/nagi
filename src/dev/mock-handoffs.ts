/** MOCK LOOKUPS. Made-up searches and pages for `pnpm dev:ui` and tests. Development only. */
import type { Handoff } from "../lib/commands/handoffs";
import type { PageBlock } from "../lib/contracts";
import { type Handlers, id, start } from "./mock-tools";

/** ?lookup=none finds nothing, and ?lookup=slow takes its time. */
const how = start.get("lookup");
const wait = (ms: number) => new Promise((done) => setTimeout(done, how === "slow" ? ms * 4 : ms));

const FOUND = [
  ["https://tides.example/why", "Why harbours have two high waters a day"],
  [
    "https://almanac.example/tables/how-they-are-made",
    "How tide tables are made, and what they leave out",
  ],
  ["https://weather.example/surge", "Storm surge: when the wind beats the table"],
  ["https://paywall.example/moon", "The moon and the sea"],
  ["https://harbour.example/pilot-notes", "Pilot notes for small harbours"],
  ["https://sea.example/history", "A short history of tide prediction"],
];

const textOf = (title: string): PageBlock[] =>
  [
    `${title}. The sea at any harbour rises and falls as a sum of simple waves, each with its own pace.`,
    "Tables are worked out years ahead from the moon and the sun alone. Wind and air pressure are not in them, and in a storm they can move the water by a metre or more.",
    "Local pilots keep their own notes, because a sandbank or a narrow mouth can delay the turn by half an hour. None of that is in the printed table either.",
    "Whoever has little water under the keel should look at the table, the forecast and the harbour itself, in that order.",
  ].map((text, i) => ({ id: `p${i + 1}`, kind: "paragraph", level: null, text }));

export const PLAN = `**Why tide tables are wrong in storms**

Cover: teal, wave

I'll look at what the tables are made from, and what moves the water besides the moon.

- Search: how tide tables are calculated
- Search: storm surge difference from predicted tide
- Search: small harbour tide delay local effects`;

export const REPORT = `Tide tables are right about the moon and silent about the weather. In a storm the water can stand a metre or more away from what they say [S1.p2].

## What a table knows

A table adds up simple waves, each with a pace of its own [S1.p1]. That can be done years ahead [S1.p2].

## What it leaves out

- **Wind and pressure.** They can push the water up or hold it down [S1.p2].
- **The shape of the harbour.** A sandbank or a narrow mouth can delay the turn by half an hour [S1.p3].

## What stays open

None of the pages say how often this matters in an ordinary year.`;

export function handoffHandlers(): Handlers {
  const all: Handoff[] = [];
  return {
    handoff_list: () => structuredClone(all),
    handoff_save: ({ item }) => {
      const at = all.findIndex((h) => h.id === item.id);
      all.splice(at < 0 ? all.length : at, 1, structuredClone(item));
      return null;
    },
    research_asked: () => null,
    lookup_search: (({ address }: { address: string }) =>
      wait(500 + (address.length % 5) * 150).then(() => {
        if (how === "none") return [];
        const from = address.length % 3;
        return FOUND.slice(from, from + 4).map(([url, title]) => ({ url, title }));
      })) as never,
    lookup_read: (({ address }: { address: string }) =>
      wait(700 + (address.length % 7) * 220).then(() => {
        if (address.includes("paywall")) throw { code: "unreadable", message: "No text." };
        const title = FOUND.find(([url]) => url === address)?.[1] ?? address;
        const blocks = textOf(title);
        return {
          ...{ id: id("capture"), tabId: "", scope: "page", blocks },
          source: { url: address, title, capturedAt: Date.now() },
          characters: blocks.reduce((n, b) => n + b.text.length, 0),
          omitted: { truncated: false, frames: 0, fields: 0 },
        };
      })) as never,
  };
}

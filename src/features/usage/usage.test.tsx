// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspaces } from "../../lib/app-state";
import type { UsageCount, UsageLimits } from "../../lib/commands/usage";
import type { Workspace } from "../../lib/contracts";

let counts: UsageCount[] = [];
let limits: UsageLimits[] = [];
const calls: [string, unknown][] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) => {
    calls.push([command, args]);
    if (command === "usage_counts") return counts;
    if (command === "usage_limits") return limits;
    return [];
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { add, by, count, daily, steps, time } from "./sums";
import { UsageSettings } from "./UsageSettings";

const two = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const row = (patch: Partial<UsageCount>): UsageCount => ({
  ...{ day: today(), provider: "claude", model: "opus", workspaceId: "p", messages: 2 },
  ...{ input: 1000, output: 500, cached: 90_000, unknown: 0, took: 90 * 60_000 },
  ...patch,
});

beforeEach(() => {
  calls.length = 0;
  counts = [];
  limits = [];
  setWorkspaces([{ id: "p", name: "Tide tables", path: "C:\\tides", trusted: true } as Workspace]);
});
afterEach(cleanup);

describe("the sums", () => {
  it("adds up, ranks and leaves no day out", () => {
    const rows = [row({}), row({ model: "haiku", messages: 5 })];
    expect(add(rows)).toMatchObject({ messages: 7, tokens: 3000, cached: 180_000 });
    const named = by(
      rows,
      (r) => r.model ?? "",
      (r) => r.model ?? "",
      "messages",
    );
    expect(named.map((p) => p.name)).toEqual(["haiku", "opus"]);
    const days = daily(rows, 7);
    expect(days.map((d) => d.messages)).toEqual([0, 0, 0, 0, 0, 0, 7]);
  });
  it("has round steps that hold the largest value", () => {
    expect(steps(0, "messages")).toEqual([0]);
    expect(steps(37, "messages")).toEqual([0, 10, 20, 30, 40]);
    const hours = steps(5 * 3_600_000, "took");
    expect(hours.at(-1)).toBeGreaterThanOrEqual(5 * 3_600_000);
    expect(hours.length).toBeLessThan(6);
  });
  it("says numbers shortly", () => {
    expect([time(0), time(4000), time(90 * 60_000)]).toEqual([
      "0 min",
      "under 1 min",
      "1 h 30 min",
    ]);
    expect([count(9999), count(1_260_000)]).toEqual(["9,999", "1.3M"]);
  });
});

describe("the page", () => {
  it("shows what a provider reports, and says when it reports nothing", async () => {
    limits = [
      {
        ...{ provider: "claude", plan: "max", reason: null, readAt: Date.now() },
        windows: [
          { kind: "session", minutes: 300, models: null, used: 99.7, resetsAt: Date.now() + 6e4 },
          { kind: "week", minutes: 10_080, models: "Fable", used: 100, resetsAt: null },
        ],
      },
      {
        ...{ provider: "grok", plan: null, windows: [], readAt: Date.now() },
        reason: "Grok doesn't tell.",
      },
    ];
    render(() => <UsageSettings />);
    // Not quite full is never said to be full.
    expect(await screen.findByText("99% used")).toBeTruthy();
    expect(screen.getByText("Used up")).toBeTruthy();
    expect(screen.getByText("No time given")).toBeTruthy();
    expect(screen.getByText("Grok doesn't tell.")).toBeTruthy();
    expect(screen.getByText(/^No message was sent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(calls).toContainEqual(["usage_limits", { again: true }]));
  });

  it("has every number of the chart in the table, and never makes up a 0", async () => {
    const quiet = { provider: "grok", model: null, input: 0, output: 0, cached: 0 } as const;
    counts = [row({}), row({ ...quiet, messages: 3, unknown: 3 })];
    render(() => <UsageSettings />);
    expect(await screen.findByText(/^5 messages, 1,500 tokens and 3 h/)).toBeTruthy();
    const chart = screen.getByRole("group", { name: /^Messages on each/ });
    fireEvent.focus(chart);
    expect(screen.getByRole("status").textContent).toMatch(/^5 on /);
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(screen.getByRole("status").textContent).toMatch(/^0 on /);
    fireEvent.click(screen.getByRole("radio", { name: "Table" }));
    expect(screen.getAllByRole("table")).toHaveLength(3);
    const own = screen.getByRole("rowheader", { name: "grok" }).closest("tr");
    expect(own?.textContent).toContain("Not told");
    expect(screen.getByText(/For 3 messages there are no tokens/)).toBeTruthy();
  });
});

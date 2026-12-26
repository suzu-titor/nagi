// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MistReport, PageShield } from "../../lib/commands/system";
import { settingsPlace } from "../settings/state";
import { ShieldButton } from "./ShieldButton";

let page: PageShield;
let report: MistReport;
let failing = false;
const asked: [string, unknown][] = [];
vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async (name: string, args: unknown) => {
    asked.push([name, args]);
    if (name === "shield_report") {
      if (failing) throw new Error("no");
      return report;
    }
    if (name === "shield_set_site") page = { ...page, siteOn: (args as { on: boolean }).on };
    return page;
  }),
  on: vi.fn(async () => () => {}),
}));

const quiet = Array.from({ length: 30 }, (_, i) => ({
  day: `2026-11-${String(i + 1).padStart(2, "0")}`,
  stopped: 0,
}));
const named = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `t${i}.example`, stopped: n - i }));

beforeEach(() => {
  asked.length = 0;
  failing = false;
  page = { tabId: "t", url: "https://example.org/", on: true, siteOn: true, blocked: 0 };
  report = { page: [], pageStopped: 0, days: quiet, stopped: 0, trackers: 0, most: [] };
});
afterEach(cleanup);

const reload = vi.fn();
const show = () =>
  render(() => <ShieldButton tabId="t" url="https://example.org/a" onReload={reload} />);
const open = async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: /^Mist/ }));
  return screen.findByRole("dialog", { name: "Mist" });
};

it("writes how many were stopped beside the shield, and past a hundred only in its name", async () => {
  page.blocked = 12;
  show();
  await screen.findByRole("button", { name: "Mist: 12 stopped on this page" });
  expect(screen.getByText("12")).toBeTruthy();
  cleanup();
  page = { ...page, blocked: 240 };
  show();
  await screen.findByRole("button", { name: "Mist: 240 stopped on this page" });
  expect(screen.getByText("99+")).toBeTruthy();
});

it("reports who was stopped on this page and in thirty days", async () => {
  page.blocked = 9;
  report = {
    page: [
      { name: "doubleclick.net", stopped: 7 },
      { name: "", stopped: 2 },
    ],
    pageStopped: 9,
    days: [
      ...quiet.slice(2),
      { day: "2026-12-25", stopped: 84 },
      { day: "2026-12-26", stopped: 1200 },
    ],
    stopped: 1284,
    trackers: 8,
    most: named(8),
  };
  const sheet = within(await open());
  await sheet.findByText("1,284 ads and trackers stopped in 30 days");
  expect(sheet.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "doubleclick.netGoogle7",
    "This site itself2",
  ]);
  expect(sheet.getByRole("slider").getAttribute("aria-valuetext")).toBe("1,200 today");

  fireEvent.click(sheet.getByRole("radio", { name: "30 days" }));
  expect(sheet.getByText("8 trackers")).toBeTruthy();
  expect(sheet.getAllByRole("listitem")).toHaveLength(5);
  fireEvent.click(sheet.getByRole("button", { name: "Show 3 more" }));
  expect(sheet.getAllByRole("listitem")).toHaveLength(8);
});

it("reads the days with the arrow keys", async () => {
  report = { ...report, stopped: 5, days: [...quiet.slice(1), { day: "2026-12-26", stopped: 5 }] };
  const sheet = within(await open());
  const days = await sheet.findByRole("slider", { name: "Stopped each day" });
  fireEvent.keyDown(days, { key: "ArrowLeft" });
  expect(days.getAttribute("aria-valuetext")).toMatch(/^0 on /);
  expect(days.getAttribute("aria-valuenow")).toBe("5");
});

it("is honest when there is nothing to report, or no report", async () => {
  const sheet = within(await open());
  await sheet.findByText("Nothing stopped yet. This fills in while you browse.");
  fireEvent.click(sheet.getByRole("radio", { name: "This page" }));
  expect(sheet.getByText("Nothing needed stopping on this page.")).toBeTruthy();
  cleanup();
  failing = true;
  const second = within(await open());
  await second.findByText(/Couldn't read the report/);
});

it("goes off for one site, says so, and loads the page again", async () => {
  const sheet = within(await open());
  fireEvent.click(sheet.getByRole("switch", { name: /Mist on example.org/ }));
  await screen.findByRole("button", { name: "Mist is off on this site" });
  expect(asked).toContainEqual(["shield_set_site", { origin: "https://example.org", on: false }]);
  expect(reload).toHaveBeenCalledOnce();
});

it("leads to its settings", async () => {
  const sheet = within(await open());
  fireEvent.click(sheet.getByRole("button", { name: "Mist settings" }));
  expect(settingsPlace()?.category).toBe("privacy");
  expect(screen.queryByRole("dialog", { name: "Mist" })).toBeNull();
});

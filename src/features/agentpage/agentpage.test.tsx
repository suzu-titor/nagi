// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentPage } from "../../lib/commands/agentpage";

const core = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  hear: new Map<string, (payload: unknown) => void>(),
  found: null as unknown,
  running: true,
  opened: [] as string[],
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(async (command: string, args: unknown) => {
    core.calls.push([command, args]);
    return command === "agent_page_state" ? core.found : null;
  }),
  on: vi.fn(async (event: string, hear: (payload: unknown) => void) => {
    core.hear.set(event, hear);
    return () => {};
  }),
}));
vi.mock("../conversation/state", () => ({
  threadId: () => "one",
  activeRun: () => (core.running ? { provider: "claude" } : undefined),
  runs: () => [{ provider: "claude" }],
  providers: () => [{ id: "claude", name: "Claude Code" }],
}));
vi.mock("../shell/tools", () => ({ openToolTab: (kind: string) => core.opened.push(kind) }));
vi.mock("../shell/view", () => ({ setNarrowPane: vi.fn() }));
vi.mock("../browser/BrowserPane", () => ({
  BrowserPane: (props: { tabId: string }) => <div data-page={props.tabId} />,
}));

import { AgentPageView } from "./AgentPageView";
import { PageStrip } from "./PageStrip";
import { watch, watching } from "./state";

const page = (more: Partial<AgentPage> = {}): AgentPage =>
  ({
    threadId: "one",
    url: "http://localhost:5173/shop",
    title: "Shop",
    held: false,
    doing: null,
    ...more,
  }) as AgentPage;
const tell = (event: string, payload: unknown) => core.hear.get(event)?.(payload);
const acts = () =>
  core.calls
    .filter(([c]) => c === "agent_page")
    .map(([, a]) => (a as { action: { kind: string } }).action.kind);

beforeEach(() => {
  core.calls.length = 0;
  core.opened.length = 0;
  core.running = true;
  core.found = null;
});
afterEach(() => {
  cleanup();
  tell("agentpage:closed", { threadId: "one" });
});

it("says over the message box that a page is used, and shows it", async () => {
  render(() => <PageStrip />);
  expect(screen.queryByRole("status")).toBeNull();
  tell("agentpage:changed", page());
  expect((await screen.findByRole("status")).textContent).toContain(
    "Claude Code uses a page localhost:5173/shop",
  );
  await fireEvent.click(screen.getByRole("button", { name: "Watch" }));
  expect(watching()).toBe(true);
  expect(core.opened).toEqual(["browser"]);
});

it("finds a page that was there before this window", async () => {
  core.found = page({ held: true });
  render(() => <PageStrip />);
  await screen.findByRole("button", { name: "Give back" });
  expect(screen.getByRole("status").textContent).toContain("Claude Code waits");
});

it("keeps the page of another conversation to itself", () => {
  render(() => <PageStrip />);
  tell("agentpage:changed", page({ threadId: "two" }));
  expect(screen.queryByRole("status")).toBeNull();
  tell("agentpage:closed", { threadId: "two" });
});

it("is taken over and given back with one press each", async () => {
  tell("agentpage:changed", page({ doing: "Clicking Buy" }));
  const { container } = render(() => <AgentPageView />);
  const driver = () => container.querySelector(".gp-driver")?.getAttribute("data-who");
  expect(screen.getByRole("status").textContent).toBe("Clicking Buy");
  expect(driver()).toBe("assistant");
  await fireEvent.click(screen.getByRole("button", { name: "Take control" }));
  tell("agentpage:changed", page({ held: true }));
  expect(driver()).toBe("person");
  await fireEvent.click(screen.getByRole("button", { name: "Give back" }));
  await vi.waitFor(() => expect(acts()).toEqual(["take", "giveBack"]));
});

it("stays to look at when the build is over, and goes when closed", async () => {
  core.running = false;
  tell("agentpage:changed", page());
  watch(true);
  render(() => <AgentPageView />);
  expect(screen.getByRole("status").textContent).toBe("Claude Code used this page");
  expect(screen.queryByRole("button", { name: "Take control" })).toBeNull();
  await fireEvent.click(screen.getByRole("button", { name: "Close this page" }));
  await vi.waitFor(() => expect(watching()).toBe(false));
  expect(acts()).toEqual(["close"]);
});

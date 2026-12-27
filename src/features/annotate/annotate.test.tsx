// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Picked } from "../../lib/commands/pick";

const core = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  hear: new Map<string, (payload: unknown) => void>(),
  added: [] as unknown[],
  full: false,
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(async (command: string, args: unknown) => {
    core.calls.push([command, args]);
    return command === "upload_keep" ? { id: "kept", bytes: 3 } : null;
  }),
  on: vi.fn(async (event: string, hear: (payload: unknown) => void) => {
    core.hear.set(event, hear);
    return () => {};
  }),
}));
vi.mock("../conversation", () => ({
  addContext: (item: unknown) => {
    if (core.full) return false;
    core.added.push(item);
    return true;
  },
  focusComposer: vi.fn(),
}));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (s: string) => s;

import { PickBar, PickButton } from ".";
import { dropNote, remarks, stopPicking } from "./state";

const part = (more: Partial<Picked> = {}): Picked => ({
  tabId: "t",
  url: "http://localhost:5173/",
  name: "button.buy",
  selector: "#order > button",
  html: "<button>Buy</button>",
  styles: "color: rgb(1, 2, 3)",
  text: "Buy a ticket",
  spot: { x: 10, y: 10, width: 100, height: 30 },
  picture: "data:image/png;base64,AAAA",
  region: false,
  ...more,
});
const tell = (event: string, payload: unknown) => core.hear.get(event)?.(payload);
const show = () => {
  render(() => (
    <>
      <PickButton tabId="t" />
      <PickBar tabId="t" />
      <div data-page-id="t" />
    </>
  ));
  fireEvent.click(screen.getByRole("button", { name: "Point at parts of the page" }));
};
const field = () => screen.findByRole("textbox", { name: "What about it?" });
const commands = () => core.calls.map(([name]) => name);

afterEach(cleanup);
beforeEach(() => {
  stopPicking();
  for (const r of remarks()) dropNote(r.id);
  core.calls.length = 0;
  core.added.length = 0;
  core.full = false;
});

it("keeps several notes and puts them on the message with their pictures", async () => {
  show();
  await waitFor(() => expect(commands()).toContain("pick_start"));
  tell("pick:picked", part());
  const first = await field();
  fireEvent.input(first, { target: { value: "Make it green" } });
  fireEvent.keyDown(first, { key: "Enter" });
  expect(await screen.findByText("Make it green")).toBeTruthy();
  expect(commands().filter((c) => c === "pick_start")).toHaveLength(2);

  tell("pick:picked", part({ name: "h1", picture: null, region: true }));
  const second = await field();
  fireEvent.input(second, { target: { value: "Shorter" } });
  fireEvent.keyDown(second, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(core.added).toHaveLength(2));
  expect(core.added[0]).toMatchObject({
    kind: "element",
    title: "button.buy",
    selector: "#order > button",
    note: "Make it green",
    image: "kept",
  });
  expect(core.added[1]).toMatchObject({ title: "Area in h1", note: "Shorter", image: null });
  expect(remarks()).toHaveLength(0);
  expect(commands()).toContain("pick_end");
});

it("leaves a part alone with Escape, and the pointing with another one", async () => {
  show();
  await waitFor(() => expect(commands()).toContain("pick_start"));
  tell("pick:picked", part());
  fireEvent.keyDown(await field(), { key: "Escape" });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Stop pointing" })).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(commands().at(-1)).toBe("pick_end");
  expect(remarks()).toHaveLength(0);
});

it("listens only to the page that is pointed at", async () => {
  show();
  await waitFor(() => expect(commands()).toContain("pick_start"));
  tell("pick:picked", part({ tabId: "other" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  tell("pick:ended", { tabId: "t" });
  tell("pick:picked", part());
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("keeps what no longer fits on the message", async () => {
  show();
  await waitFor(() => expect(commands()).toContain("pick_start"));
  core.full = true;
  tell("pick:picked", part());
  fireEvent.keyDown(await field(), { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(commands()).toContain("upload_keep"));
  expect(remarks()).toHaveLength(1);
});

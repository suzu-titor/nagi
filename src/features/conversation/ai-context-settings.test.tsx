// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Settings } from "../../lib/contracts";

const saved = vi.hoisted(() => [] as { settings: Settings }[]);
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  on: async () => () => {},
  call: async (name: string, args: { settings: Settings }) => {
    if (name === "settings_save") saved.push(args);
    return null;
  },
}));
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} }) as never;

const { setSettings } = await import("../../lib/app-state");
const { SETTINGS } = await import("../../lib/settings");
const { AiContextSettings } = await import("./AiContextSettings");
// Saving loads it, which takes seconds when the computer is busy.
await import("../shell/data");

vi.setConfig({ testTimeout: 20_000 });
const last = () => saved.at(-1)?.settings.ai;
const pick = (name: string, label: string) => {
  const list = screen.getByRole<HTMLSelectElement>("combobox", { name });
  const at = [...list.options].findIndex((o) => o.textContent === label);
  list.selectedIndex = at;
  fireEvent.change(list);
};

beforeEach(() => {
  saved.length = 0;
  setSettings(structuredClone(SETTINGS));
  render(() => <AiContextSettings />);
});
afterEach(cleanup);

it("saves whether pages go with every question, and whether selected text is used", async () => {
  pick("Pages you have open", "Add to every question");
  await waitFor(() => expect(last()?.pages).toBe("always"));
  fireEvent.click(screen.getByRole("switch", { name: "Use selected text" }));
  await waitFor(() => expect(last()?.useSelection).toBe(false));
});

it("keeps a site away until the person changes or removes that", async () => {
  const box = screen.getByRole("textbox", { name: "Add a site" });
  fireEvent.input(box, { target: { value: "www.mybank.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(last()?.sites).toEqual({ "mybank.example": "never" }));
  pick("Pages on mybank.example", "Add when I ask about them");
  await waitFor(() => expect(last()?.sites).toEqual({ "mybank.example": "ask" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove the choice for mybank.example" }));
  await waitFor(() => expect(last()?.sites).toEqual({}));
});

it("says what to write when it is not an address", async () => {
  const box = screen.getByRole("textbox", { name: "Add a site" });
  fireEvent.input(box, { target: { value: "not a site" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByRole("alert").textContent).toBe("Write an address like example.com.");
  expect(saved).toEqual([]);
});

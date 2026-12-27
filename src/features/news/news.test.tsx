// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import pack from "../../../package.json";

const core = vi.hoisted(() => ({ current: "0.9.0", welcoming: false }));
vi.mock("../../lib/ipc", () => ({
  on: vi.fn(async () => () => {}),
  call: vi.fn(async () => ({ current: core.current, found: null })),
}));
vi.mock("../welcome/state", () => ({ welcoming: () => core.welcoming }));
const { News, Notes, showAllNews, tellNews } = await import(".");
const { closeNews, shown, unread, versions } = await import("./state");
const { compareVersions, readParts } = await import("./words");

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  Object.assign(core, { current: "0.9.0", welcoming: false });
  localStorage.clear();
  closeNews();
});
afterEach(cleanup);

it("has something to say about this version, newest first", () => {
  expect(versions[0]?.version).toBe(pack.version);
  expect(versions.every((v) => v.date && v.parts.some((p) => p.items.length))).toBe(true);
  const order = versions.map((v) => v.version);
  expect([...order].sort((a, b) => compareVersions(b, a))).toEqual(order);
});

it("reads a list, its heading, and notes that are only a sentence", () => {
  expect(readParts("### New\n\n- Notes that float. They stay.\n- Quick\n")).toEqual([
    {
      heading: "New",
      words: [],
      items: [
        { lead: "Notes that float.", rest: "They stay." },
        { lead: "", rest: "Quick" },
      ],
    },
  ]);
  expect(readParts("New\n- Quick")[0]?.heading).toBe("New");
  expect(readParts("Just faster.")).toEqual([
    { heading: null, words: ["Just faster."], items: [] },
  ]);
});

it("tells of everything since the version read about last", () => {
  const seen = (read: string | null, now: string) => unread(read, now).map((v) => v.version);
  expect(seen("0.6.0", "0.9.0")).toEqual(["0.9.0", "0.7.0"]);
  expect(seen(null, "0.9.0")).toEqual(["0.9.0"]);
  expect(seen("0.6.0", "0.7.0")).toEqual(["0.7.0"]);
  expect(seen("0.10.0", "0.9.0")).toEqual([]);
});

it("opens once after an update, with the earlier versions a press away", async () => {
  render(() => <News />);
  await tellNews();
  const dialog = await screen.findByRole("dialog", { name: "What's new" });
  expect(within(dialog).getByRole("heading", { name: /^Nagi 0\.9\.0/ })).toBeTruthy();
  expect(within(dialog).queryByRole("heading", { name: /^Nagi 0\.7\.0/ })).toBeNull();
  expect(within(dialog).getByText("Undo a message, files included.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Earlier versions" }));
  expect(within(dialog).getByRole("heading", { name: /Nagi 0\.5\.0/ })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  await waitFor(() => expect(shown()).toBeNull());
  await tellNews();
  expect(shown()).toBeNull();
  showAllNews();
  expect(shown()).toHaveLength(versions.length);
});

it("leaves someone who has just installed Nagi to the welcome", async () => {
  core.welcoming = true;
  await tellNews();
  expect(shown()).toBeNull();
  core.welcoming = false;
  await tellNews();
  expect(shown()).toBeNull();
});

it("shows words from outside as words", () => {
  const { container } = render(() => (
    <Notes version="1.0.0" text={"New\n- <img src=x> Bold. **Not** a tag"} />
  ));
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("<img src=x> Bold.");
});

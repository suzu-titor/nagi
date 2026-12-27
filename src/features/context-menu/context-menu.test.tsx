// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NativeMenu, NativeMenuItem } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { closeMenu, MenuHost } from "../../ui";
import { pageStill } from "../../ui/overlay";
import { attachContextMenu } from "./index";
import { interfaceRows, pageRows } from "./rows";

let rightClicked: (asked: NativeMenu) => void = () => {};
vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async () => null),
  on: vi.fn(async (_: string, handler: typeof rightClicked) => {
    rightClicked = handler;
    return () => {};
  }),
}));
beforeEach(() => {
  Element.prototype.getAnimations = () => [];
  window.matchMedia = (() => ({ matches: true })) as never;
  vi.mocked(call).mockClear();
});
let stop = () => {};
afterEach(() => {
  closeMenu();
  stop();
  cleanup();
  document.body.textContent = "";
});

let next = 1;
function item(name: string, extra: Partial<NativeMenuItem> = {}): NativeMenuItem {
  const base = { id: next++, name, label: name, shortcut: "", checked: false, children: [] };
  return { ...base, kind: "command", enabled: true, ...extra };
}
const rule = () => item("", { kind: "separator" });
function asked(extra: Partial<NativeMenu>): NativeMenu {
  const base = { token: 7, page: null, items: [], x: 0, y: 0, editable: false };
  return { ...base, selection: "", link: null, still: null, ...extra };
}
const labels = (rows: ReturnType<typeof pageRows>) =>
  rows.map((r) =>
    r === "separator" ? "-" : "label" in r ? r.label : "heading" in r ? r.heading : r.slider,
  );
const does = { pick: () => {}, copyText: () => {} };

it("gives a field its writing rows, with spelling first and nothing of the browser's", () => {
  const items = ["spellcheck", "back", "reload", "print", "saveAs", "cut", "copy", "paste"].map(
    (name) => item(name, { enabled: name !== "cut" }),
  );
  const rows = interfaceRows(asked({ editable: true, items }), document.body, does);
  expect(labels(rows)).toEqual([
    "spellcheck",
    "-",
    "Undo",
    "Redo",
    "-",
    "Cut",
    "Copy",
    "Paste",
    "Paste as plain text",
    "Select all",
  ]);
  expect(rows.find((r) => r !== "separator" && "label" in r && r.label === "Cut")).toMatchObject({
    disabled: true,
  });
});

it("offers for selected text and for a link only what can be done with them", () => {
  const items = [item("copy"), item("inspectElement")];
  const chosen = asked({ items, selection: " tide tables " });
  const attach = vi.fn();
  expect(labels(interfaceRows(chosen, document.body, { ...does, attach }))).toEqual([
    "Copy",
    "Add to this message",
    "-",
    "Inspect",
  ]);
  const link = document.createElement("a");
  link.href = "https://example.org/";
  expect(labels(interfaceRows(asked({}), link, does))).toEqual(["Open", "Copy link"]);
  link.setAttribute("href", "#cite-1");
  expect(labels(interfaceRows(asked({}), link, does))).toEqual(["Open"]);
  expect(interfaceRows(asked({ items: [item("reload")] }), document.body, does)).toEqual([]);
});

it("draws a page's menu with the same rows in the same order", () => {
  const picked: number[] = [];
  const share = item("share", { kind: "submenu", children: [item("copy")] });
  const spell = item("spell", { kind: "checkbox", checked: true, shortcut: "Ctrl+S" });
  const back = item("back", { enabled: false, shortcut: "Alt+Left Arrow" });
  const rows = pageRows([rule(), back, rule(), rule(), share, spell, rule()], (id) =>
    picked.push(id),
  );
  expect(labels(rows)).toEqual(["back", "-", "share", "spell"]);
  expect(rows[0]).toMatchObject({ disabled: true, hint: "Alt+Left Arrow" });
  expect(rows[2]).toMatchObject({ items: [{ label: "copy" }] });
  expect(rows[3]).toMatchObject({ checked: true, hint: "Ctrl+S" });
  (rows[3] as { onSelect: () => void }).onSelect();
  expect(picked).toEqual([spell.id]);
});

it("draws a line between Nagi's own rows on a page and the browser's", () => {
  const list = ["Ask about this page", "Summarize this page", "back", "reload"].map((n) => item(n));
  expect(labels(pageRows(list, () => {}))).toEqual([
    "Ask about this page",
    "Summarize this page",
    "-",
    "back",
    "reload",
  ]);
});

const done = () => vi.mocked(call).mock.calls.filter(([command]) => command === "menu_done");

it("sends the chosen row back once, and none when the menu is only closed", async () => {
  stop = attachContextMenu();
  render(() => (
    <>
      <input aria-label="Name" />
      <MenuHost />
    </>
  ));
  const field = screen.getByLabelText("Name");
  const copy = item("copy", { label: "Copy" });
  field.focus();
  fireEvent.contextMenu(field, { clientX: 20, clientY: 30 });
  rightClicked(asked({ editable: true, items: [copy] }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Copy/ }));
  await waitFor(() => expect(done()).toEqual([["menu_done", { token: 7, command: copy.id }]]));
  expect(document.activeElement).toBe(field);

  vi.mocked(call).mockClear();
  rightClicked(asked({ token: 8, editable: true, items: [copy] }));
  fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(done()).toEqual([["menu_done", { token: 8, command: null }]]));
});

it("answers at once when there is nothing to show", async () => {
  stop = attachContextMenu();
  render(() => <MenuHost />);
  rightClicked(asked({ items: [item("reload")] }));
  await waitFor(() => expect(done()).toEqual([["menu_done", { token: 7, command: null }]]));
  expect(screen.queryByRole("menu")).toBeNull();
});

it("lays a page's menu over the picture that came with it", async () => {
  stop = attachContextMenu();
  render(() => (
    <>
      <div class="browser-pane" data-page-id="tab" />
      <MenuHost />
    </>
  ));
  const still = "data:image/jpeg;base64,AA==";
  rightClicked(asked({ page: "tab", still, items: [item("back", { label: "Back" })] }));
  await screen.findByRole("menuitem", { name: "Back" });
  expect(pageStill()).toEqual({ id: "tab", src: still });
  expect(call).toHaveBeenCalledWith("browser_focus_ui");
  closeMenu();
  expect(pageStill()).toBeNull();
  await waitFor(() => expect(done()).toHaveLength(1));
});

it("offers a note for selected words of a page, ahead of the page's own rows", () => {
  const add = vi.fn();
  const rows = pageRows([item("copy", { label: "Copy" })], () => {}, { note: add });
  expect(labels(rows)).toEqual(["Add to note", "Copy"]);
  const [first] = rows;
  if (first && first !== "separator" && "onSelect" in first) first.onSelect?.();
  expect(add).toHaveBeenCalledOnce();
});

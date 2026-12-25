// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overlays } from "../lib/app-state";
import { closeMenu, MenuHost, type MenuItem, openMenu } from ".";
import { heading, place } from "./menu-place";

afterEach(() => {
  closeMenu();
  cleanup();
  vi.useRealTimers();
});

function show(items: MenuItem[], onClose?: () => void) {
  render(() => (
    <>
      <button type="button">Anchor</button>
      <MenuHost />
    </>
  ));
  const anchor = screen.getByText("Anchor");
  anchor.focus();
  openMenu(anchor, "Things", items, "start", onClose);
  return anchor;
}

const focused = () => document.activeElement?.textContent;
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
const menus = () => screen.queryAllByRole("menu").map((m) => m.getAttribute("aria-label"));
const chosen = vi.fn();
const row = (label: string, extra: Partial<Exclude<MenuItem, string>> = {}): MenuItem => ({
  label,
  onSelect: () => chosen(label),
  ...extra,
});

const NESTED: MenuItem[] = [
  row("Copy"),
  { label: "Move to", items: [row("Left"), row("Right", { disabled: true }), row("Top")] },
  "separator",
  row("Delete", { danger: true }),
];

it("picks no row after a right click, and the first after the menu key", () => {
  render(() => <MenuHost />);
  openMenu({ x: 5, y: 5, quiet: true }, "Right click", [row("Copy"), row("Paste")]);
  expect(document.activeElement?.getAttribute("role")).toBe("menu");
  press("ArrowUp");
  expect(focused()).toBe("Paste");
  closeMenu();
  openMenu({ x: 5, y: 5 }, "Menu key", [row("Copy"), row("Paste")]);
  expect(focused()).toBe("Copy");
});

it("keeps the ring for the keyboard, not for a row under the pointer", () => {
  show([row("Copy"), row("Paste")]);
  const menu = screen.getByRole("menu");
  fireEvent.pointerMove(screen.getByRole("menuitem", { name: "Paste" }));
  expect(focused()).toBe("Paste");
  expect(menu.hasAttribute("data-pointed")).toBe(true);
  press("ArrowUp");
  expect(focused()).toBe("Copy");
  expect(menu.hasAttribute("data-pointed")).toBe(false);
});

describe("a submenu", () => {
  it("opens with the right arrow and closes with the left arrow or Escape", () => {
    show(NESTED);
    press("ArrowDown");
    expect(focused()).toBe("Move to");
    expect(screen.getByRole("menuitem", { name: "Move to" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    press("ArrowRight");
    expect(menus()).toEqual(["Things", "Move to"]);
    expect(focused()).toBe("Left");
    expect(screen.getByRole("menuitem", { name: "Move to" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    press("ArrowDown");
    expect(focused()).toBe("Top");
    press("ArrowLeft");
    expect(menus()).toEqual(["Things"]);
    expect(focused()).toBe("Move to");
    press("ArrowRight");
    press("Escape");
    expect(menus()).toEqual(["Things"]);
    expect(focused()).toBe("Move to");
    press("Escape");
    expect(menus()).toEqual([]);
  });

  it("chooses a row inside it, closes everything and gives focus back", () => {
    chosen.mockClear();
    const anchor = show(NESTED);
    press("ArrowDown");
    press("ArrowRight");
    press("End");
    fireEvent.click(screen.getByRole("menuitem", { name: "Top" }));
    expect(chosen).toHaveBeenCalledExactlyOnceWith("Top");
    expect(menus()).toEqual([]);
    expect(document.activeElement).toBe(anchor);
    expect(overlays()).toBeLessThanOrEqual(1);
  });

  it("opens when the pointer rests on its row and closes when it rests elsewhere", () => {
    vi.useFakeTimers();
    show(NESTED);
    fireEvent.pointerMove(screen.getByRole("menuitem", { name: "Move to" }));
    expect(menus()).toEqual(["Things"]);
    vi.advanceTimersByTime(100);
    expect(menus()).toEqual(["Things", "Move to"]);
    // The pointer opened it, so the keyboard stays on the row.
    expect(focused()).toBe("Move to");
    fireEvent.pointerMove(screen.getByRole("menuitem", { name: "Copy" }));
    expect(menus()).toEqual(["Things"]);
  });

  it("counts as one overlay however deep it goes", () => {
    show(NESTED);
    press("ArrowDown");
    press("ArrowRight");
    expect(overlays()).toBe(1);
  });
});

describe("typing in a menu", () => {
  const places = [row("Settings"), row("Search commands"), row("Sources"), row("Downloads")];

  it("jumps to what the letters spell, and walks the rows on one repeated letter", () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
    show(places);
    press("s");
    expect(focused()).toBe("Search commands");
    press("s");
    expect(focused()).toBe("Sources");
    press("s");
    expect(focused()).toBe("Settings");
    vi.advanceTimersByTime(1_000);
    press("s");
    press("o");
    expect(focused()).toBe("Sources");
    vi.advanceTimersByTime(1_000);
    press("d");
    expect(focused()).toBe("Downloads");
  });
});

describe("closing", () => {
  it("tells whoever asked, once, whether or not something was chosen", () => {
    const closed = vi.fn();
    show([row("One")], closed);
    press("Escape");
    expect(closed).toHaveBeenCalledOnce();
    cleanup();
    closed.mockClear();
    show([row("One")], closed);
    openMenu({ x: 4, y: 4 }, "Another", [row("Two")]);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("keeps where focus was when one menu takes another's place", () => {
    const anchor = show([row("One")]);
    openMenu({ x: 4, y: 4 }, "Another", [row("Two")]);
    press("Escape");
    expect(document.activeElement).toBe(anchor);
  });

  it("gives way to a shortcut and to the wheel elsewhere", () => {
    show([row("One")]);
    press("k", { ctrlKey: true });
    expect(menus()).toEqual([]);
    openMenu({ x: 4, y: 4 }, "Again", [row("One")]);
    fireEvent.wheel(screen.getByRole("menuitem"));
    expect(menus()).toEqual(["Again"]);
    fireEvent.wheel(document.body);
    expect(menus()).toEqual([]);
  });

  it("marks what deletes, and leaves the icon column out of a menu without icons", () => {
    show(NESTED);
    expect(screen.getByRole("menuitem", { name: "Delete" }).hasAttribute("data-danger")).toBe(true);
    expect(screen.getByRole("menu").hasAttribute("data-bare")).toBe(true);
    openMenu({ x: 4, y: 4 }, "Checked", [row("One", { checked: false })]);
    expect(screen.getByRole("menu").hasAttribute("data-bare")).toBe(false);
  });
});

describe("placing", () => {
  const view = { width: 1000, height: 700 };
  const size = { width: 200, height: 300 };
  const button = { left: 40, right: 140, top: 650, bottom: 680 };

  it("opens upwards from a button with no room below", () => {
    const at = place({ kind: "under", box: button, align: "start" }, size, view);
    expect([at.x, at.y, at.maxHeight]).toEqual([40, 650 - 6 - 300, undefined]);
  });

  it("scrolls on the roomier side when it fits on neither", () => {
    const middle = { left: 40, right: 140, top: 350, bottom: 380 };
    const at = place(
      { kind: "under", box: middle, align: "start" },
      { ...size, height: 900 },
      view,
    );
    expect([at.y, at.maxHeight]).toEqual([8, 350 - 6 - 8]);
  });

  it("turns away from the edge it was asked for at", () => {
    const at = place({ kind: "point", x: 995, y: 695 }, size, view);
    expect([at.x, at.y]).toEqual([1000 - 208, 700 - 308]);
    const free = place({ kind: "point", x: 30, y: 40 }, size, view);
    expect([free.x, free.y]).toEqual([30, 40]);
  });

  it("puts a submenu beside its panel, and on the other side at the edge", () => {
    const row = { left: 100, right: 300, top: 200, bottom: 234 };
    const panel = { left: 94, right: 306, top: 150, bottom: 450 };
    expect(place({ kind: "beside", row, panel }, size, view).x).toBe(302);
    const far = { ...panel, left: 750, right: 962 };
    const at = place({ kind: "beside", row, panel: far }, size, view);
    expect([at.x, at.y]).toEqual([750 - 200 + 4, 194]);
  });

  it("forgives a diagonal towards the submenu and nothing else", () => {
    const sub = { left: 300, right: 500, top: 100, bottom: 400 };
    expect(heading([200, 200], [220, 215], sub)).toBe(true);
    expect(heading([200, 200], [201, 240], sub)).toBe(false);
    expect(heading([200, 200], [180, 200], sub)).toBe(false);
    expect(heading([600, 200], [580, 210], sub)).toBe(true);
    expect(heading([200, 200], [200, 200], sub)).toBe(false);
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { overlays } from "../lib/app-state";
import {
  type Command,
  CommandPalette,
  closeMenu,
  Dialog,
  dismissToast,
  MenuHost,
  modalOpen,
  openMenu,
  Splitter,
  showToast,
  ToastHost,
} from ".";
import { filterCommands } from "./CommandPalette";

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  closeMenu();
  dismissToast();
  cleanup();
});

describe("overlay count", () => {
  it("holds while a dialog is open and drops when it closes", () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <Dialog open={open()} title="Hello" onClose={() => setOpen(false)}>
        Body
      </Dialog>
    ));
    expect(overlays()).toBe(0);
    setOpen(true);
    expect(overlays()).toBe(1);
    expect(modalOpen()).toBe(true);
    fireEvent.click(screen.getByLabelText("Close"));
    expect(overlays()).toBe(0);
    expect(modalOpen()).toBe(false);
  });

  it("drops when the owner is unmounted with the overlay still open", () => {
    const [shown, setShown] = createSignal(true);
    render(() => (
      <Show when={shown()}>
        <Dialog open title="Hello" onClose={() => {}}>
          Body
        </Dialog>
        <CommandPalette open commands={[]} onClose={() => {}} />
      </Show>
    ));
    expect(overlays()).toBe(2);
    setShown(false);
    expect(overlays()).toBe(0);
  });

  it("counts menus, but not messages, which never cover the document", () => {
    render(() => (
      <>
        <button type="button">Anchor</button>
        <MenuHost />
        <ToastHost />
      </>
    ));
    showToast("Saved");
    expect(overlays()).toBe(0);
    const run = vi.fn();
    openMenu(screen.getByText("Anchor"), "Things", [{ label: "One", onSelect: run }]);
    expect(overlays()).toBe(1);
    // Replacing one menu with another must not leak a count.
    openMenu(screen.getByText("Anchor"), "Others", [{ label: "Two", onSelect: run }]);
    expect(overlays()).toBe(1);
    fireEvent.click(screen.getByText("Two"));
    expect(run).toHaveBeenCalledOnce();
    expect(overlays()).toBe(0);
  });
});

describe("Toast", () => {
  const shown = () => screen.getByRole("status").querySelector("span")?.textContent;

  it("keeps a message with a way back behind the ones that come in between", () => {
    vi.useFakeTimers();
    try {
      render(() => <ToastHost />);
      const undo = vi.fn();
      const usable = showToast("Page deleted", {
        key: "undo",
        action: { label: "Undo", run: undo },
      });
      showToast("Copied");
      expect(shown()).toBe("Copied");
      expect(usable()).toBe(true);
      vi.advanceTimersByTime(5_000);
      expect(shown()).toBe("Page deleted");
      vi.advanceTimersByTime(8_000);
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(undo).toHaveBeenCalledOnce();
      expect(usable()).toBe(false);
      expect(shown()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts a message in the place of the one with the same key, and of any without", () => {
    render(() => <ToastHost />);
    const first = showToast("Page deleted", { key: "undo" });
    const other = showToast("Copied");
    const second = showToast("2 pages deleted", { key: "undo" });
    expect([first(), other(), second()]).toEqual([false, false, true]);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(shown()).toBeUndefined();
  });
});

describe("Menu", () => {
  it("moves with arrows, skips disabled rows, and returns focus on Escape", () => {
    render(() => (
      <>
        <button type="button">Anchor</button>
        <MenuHost />
      </>
    ));
    const anchor = screen.getByText("Anchor");
    anchor.focus();
    const noop = () => {};
    openMenu(anchor, "Things", [
      { label: "One", onSelect: noop },
      { label: "Off", disabled: true, onSelect: noop },
      { label: "Three", onSelect: noop },
    ]);
    const menu = screen.getByRole("menu");
    expect(document.activeElement?.textContent).toBe("One");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Three");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("One");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(anchor);
  });
});

describe("where a menu opens", () => {
  it("keeps all of it in the window, also while it still grows into place", () => {
    const size = (name: "offsetWidth" | "offsetHeight", value: number) =>
      vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(value);
    const spies = [size("offsetWidth", 200), size("offsetHeight", 300)];
    const small = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 20, 30));
    try {
      const one = { label: "One", onSelect: () => {} };
      render(() => (
        <>
          <button type="button" onContextMenu={(e) => openMenu(e, "Things", [one])}>
            Corner
          </button>
          <MenuHost />
        </>
      ));
      const at = { clientX: innerWidth - 5, clientY: innerHeight - 5 };
      fireEvent.contextMenu(screen.getByText("Corner"), at);
      const { left, top } = screen.getByRole("menu").style;
      expect([left, top]).toEqual([`${innerWidth - 208}px`, `${innerHeight - 308}px`]);
    } finally {
      for (const spy of [...spies, small]) spy.mockRestore();
    }
  });
});

describe("Splitter", () => {
  const setup = (invert = false) => {
    const [value, setValue] = createSignal(200);
    const commit = vi.fn();
    render(() => (
      <Splitter
        label="Width"
        orientation="vertical"
        value={value()}
        min={180}
        max={300}
        invert={invert}
        onInput={setValue}
        onCommit={commit}
        onReset={() => setValue(220)}
      />
    ));
    return { bar: screen.getByRole("separator"), value, commit };
  };

  it("resizes from the keyboard within its limits", () => {
    const { bar, value, commit } = setup();
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    expect(value()).toBe(216);
    fireEvent.keyDown(bar, { key: "ArrowRight", shiftKey: true });
    expect(value()).toBe(280);
    fireEvent.keyDown(bar, { key: "ArrowRight", shiftKey: true });
    expect(value()).toBe(300);
    fireEvent.keyDown(bar, { key: "Home" });
    expect(value()).toBe(180);
    expect(bar.getAttribute("aria-valuenow")).toBe("180");
    expect(commit).toHaveBeenCalledTimes(4);
  });

  it("follows the arrow's direction when the panel is on the far side", () => {
    const { bar, value } = setup(true);
    fireEvent.keyDown(bar, { key: "ArrowLeft" });
    expect(value()).toBe(216);
  });

  it("resets on double-click", () => {
    const { bar, value } = setup();
    fireEvent.dblClick(bar);
    expect(value()).toBe(220);
  });
});

describe("filterCommands", () => {
  const command = (label: string, detail?: string): Command => ({
    id: label,
    label,
    detail,
    group: "Actions",
    run: () => {},
  });

  it("needs every word and ranks label starts first", () => {
    const all = [command("Show terminal"), command("Terminal help"), command("Notes", "terminal")];
    expect(filterCommands(all, "term").map((c) => c.label)).toEqual([
      "Terminal help",
      "Show terminal",
      "Notes",
    ]);
    expect(filterCommands(all, "show term")).toHaveLength(1);
    expect(filterCommands(all, "zzz")).toHaveLength(0);
  });
});

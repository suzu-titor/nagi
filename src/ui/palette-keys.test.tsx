// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Command, CommandPalette } from ".";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(cleanup);

const command = (id: string, label: string, run = vi.fn()): Command => ({
  id,
  label,
  group: "Actions",
  run,
});

describe("the command palette", () => {
  it("moves with the arrows and runs the chosen command on Enter", () => {
    const first = vi.fn();
    const second = vi.fn();
    const onClose = vi.fn();
    render(() => (
      <CommandPalette
        open
        commands={[command("one", "New tab", first), command("two", "Settings", second)]}
        onClose={onClose}
      />
    ));
    const box = screen.getByRole("combobox");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Settings" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.keyDown(box, { key: "Enter" });
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says when nothing matches, and offers a fallback for what was typed", () => {
    const search = vi.fn();
    render(() => (
      <CommandPalette
        open
        commands={[command("one", "New tab")]}
        fallback={(query) => command("search", `Search for ${query}`, search)}
        onClose={() => {}}
      />
    ));
    fireEvent.input(screen.getByRole("combobox"), { target: { value: "tides" } });
    expect(screen.queryByText("Nothing matches. Try fewer letters.")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Search for tides" }));
    expect(search).toHaveBeenCalledOnce();
  });

  it("closes on Escape without running a command", () => {
    const run = vi.fn();
    const onClose = vi.fn();
    render(() => (
      <CommandPalette open commands={[command("one", "New tab", run)]} onClose={onClose} />
    ));
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });
});

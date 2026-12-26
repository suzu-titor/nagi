// @vitest-environment jsdom
/** Values under the title of a page, and the properties themselves. */
import { fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Field, FieldKind, PropValue } from "../../../lib/contracts";
import { notebook, page, prepareDom } from "../test-backend";

vi.mock("../../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../../lib/ipc")>()),
  call: vi.fn(),
}));

import { flushAll } from "../../../lib/flush";
import { cards, clearCards } from "../cards";
import { longDay } from "../linked";
import { ids, showPane } from "../test-pane";

prepareDom();
beforeEach(clearCards);

const field = (kind: FieldKind, name: string, options: string[] = []): Field => ({
  id: `${name.toLowerCase()}0001`,
  name,
  kind,
  options: options.map((o) => ({ id: `${o.toLowerCase()}0001`, name: o, color: "amber" })),
});
async function show(fields: Field[], values: Record<string, PropValue> = {}) {
  const { b, p, q } = ids();
  const notes = [p, q].map((id) => page(id, "", { notebookId: b }));
  const pane = showPane([{ ...notebook(b), fields }], notes, { book: b, note: p });
  const { native } = pane;
  for (const [fieldId, value] of Object.entries(values)) {
    await native.call("note_set_prop", { id: p, fieldId, value });
  }
  native.calls.length = 0;
  await waitFor(() => expect(cards.length).toBe(2));
  const last = () => native.called("note_set_prop").at(-1)?.value;
  const saved = () => native.books.find((x) => x.id === b)?.fields ?? [];
  return { ...pane, b, p, q, last, saved };
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const write = (box: HTMLElement, value: string) => fireEvent.input(box, { target: { value } });
const press = (box: Element | null, key: string) => fireEvent.keyDown(box as Element, { key });
const property = async (name: string, item: string) => {
  fireEvent.click(await button(name));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};

describe("a value", () => {
  it("is not mentioned in a notebook without properties", async () => {
    await show([]);
    await screen.findByRole("textbox", { name: "Page title" });
    expect(screen.queryByRole("region", { name: "Properties" })).toBeNull();
  });

  it("is written in place: text, and Escape leaves it as it was", async () => {
    const { last, native } = await show([field("text", "Place")]);
    fireEvent.click(await button("Place: empty"));
    const line = screen.getByRole("textbox", { name: "Place" });
    write(line, " Whitby ");
    press(line, "Enter");
    await waitFor(() => expect(last()).toBe("Whitby"));
    const shown = await button("Place: Whitby");
    expect(document.activeElement).toBe(shown);
    fireEvent.click(shown);
    write(screen.getByRole("textbox", { name: "Place" }), "Elsewhere");
    press(screen.getByRole("textbox", { name: "Place" }), "Escape");
    await button("Place: Whitby");
    await waitFor(() => expect(native.called("note_set_prop")).toHaveLength(1));
  });

  it("keeps a number, and refuses what is not one", async () => {
    const { last, native } = await show([field("number", "Depth")]);
    fireEvent.click(await button("Depth: empty"));
    const line = screen.getByRole("textbox", { name: "Depth" });
    write(line, "deep");
    press(line, "Enter");
    await screen.findByText("“deep” is not a number, so it was not kept.");
    expect(native.called("note_set_prop")).toHaveLength(0);
    write(line, "3,5");
    press(line, "Enter");
    await waitFor(() => expect(last()).toBe(3.5));
  });

  it("takes a day from the calendar with the keyboard, or as it is written", async () => {
    const { last } = await show([field("date", "Due")], { due0001: "2026-12-29" });
    fireEvent.click(await button(/^Due: .*29/));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("29"));
    press(document.activeElement, "ArrowRight");
    press(document.activeElement, "ArrowDown");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(longDay(new Date(2027, 0, 6)));
    fireEvent.click(document.activeElement as Element);
    await waitFor(() => expect(last()).toBe("2027-01-06"));
    fireEvent.click(await button(/^Due: /));
    const typed = screen.getByRole("textbox", { name: "Due as year, month and day" });
    write(typed, "soon");
    press(typed, "Enter");
    screen.getByText(/^Write the day like/);
    write(typed, "1890-05-01");
    press(typed, "Enter");
    await waitFor(() => expect(last()).toBe("1890-05-01"));
  });

  it("is ticked and unticked", async () => {
    const { last } = await show([field("check", "Read")]);
    const box = await screen.findByRole("checkbox", { name: "Read" });
    fireEvent.click(box);
    await waitFor(() => expect(last()).toBe(true));
    fireEvent.click(box);
    await waitFor(() => expect(last()).toBeNull());
  });

  it("is one of the options, or a new one that was typed", async () => {
    const { last, saved } = await show([field("choice", "State", ["Open", "Shut"])]);
    fireEvent.click(await button("State: empty"));
    const find = screen.getByRole("combobox");
    press(find, "ArrowDown");
    press(find, "Enter");
    await waitFor(() => expect(last()).toBe("shut0001"));
    fireEvent.click(await button("State: Shut"));
    write(screen.getByRole("combobox"), "Ajar");
    press(screen.getByRole("combobox"), "Enter");
    await button("State: Ajar");
    expect(saved()[0]?.options.map((o) => o.name)).toEqual(["Open", "Shut", "Ajar"]);
    expect(saved()[0]?.options[2]?.color).not.toBe("blue");
  });

  it("is any number of options, and the list stays open meanwhile", async () => {
    const { last } = await show([field("choices", "Areas", ["Maths", "Chart"])]);
    fireEvent.click(await button("Areas: empty"));
    fireEvent.click(screen.getByRole("option", { name: "Maths" }));
    write(screen.getByRole("combobox"), "Music");
    press(screen.getByRole("combobox"), "Enter");
    await waitFor(() => expect(last()).toHaveLength(2));
    fireEvent.click(screen.getByRole("option", { name: "Maths" }));
    await waitFor(() => expect(last()).toHaveLength(1));
    fireEvent.click(screen.getByRole("option", { name: "Music" }));
    await waitFor(() => expect(last()).toBeNull());
  });

  it("is as it was when it cannot be saved", async () => {
    const { native } = await show([field("text", "Place"), field("check", "Read")], {
      place0001: "Whitby",
    });
    fireEvent.click(await button("Place: Whitby"));
    native.failing.add("note_set_prop");
    const line = screen.getByRole("textbox", { name: "Place" });
    write(line, "Hull");
    press(line, "Enter");
    await screen.findByText("The disk is full.");
    await button("Place: Whitby");
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: "Read" });
    fireEvent.click(box);
    await waitFor(() => expect(box.checked).toBe(false));
  });

  it("is saved when Nagi closes while it is being written", async () => {
    const { last } = await show([field("text", "Place")]);
    fireEvent.click(await button("Place: empty"));
    write(screen.getByRole("textbox", { name: "Place" }), "Hull");
    await flushAll();
    expect(last()).toBe("Hull");
  });
});

describe("a property", () => {
  const dialog = () => screen.findByRole("dialog");

  it("is added with its options", async () => {
    const { saved } = await show([field("text", "Place")]);
    fireEvent.click(await button("Add property"));
    const box = within(await dialog());
    fireEvent.submit(box.getByRole("textbox", { name: "Name" }).closest("form") as Element);
    box.getByText("Give the property a name.");
    write(box.getByRole("textbox", { name: "Name" }), "place");
    fireEvent.click(box.getByRole("button", { name: "Add property" }));
    fireEvent.submit(document.querySelector("form.pp-form") as Element);
    box.getByText("This notebook already has a property called “place”.");
    write(box.getByRole("textbox", { name: "Name" }), "State");
    fireEvent.change(box.getByRole("combobox"), { target: { value: "choice" } });
    fireEvent.click(box.getByRole("button", { name: "Add option" }));
    write(box.getByRole("textbox", { name: "Option 1" }), "Open");
    press(box.getByRole("textbox", { name: "Option 1" }), "Enter");
    // The second one was never named, so it is not an option.
    box.getByRole("textbox", { name: "Option 2" });
    fireEvent.submit(document.querySelector("form.pp-form") as Element);
    await button("State: empty");
    expect(saved()[1]).toMatchObject({ kind: "choice", options: [{ name: "Open" }] });
    expect(saved()[1]?.options).toHaveLength(1);
  });

  it("has options that are renamed, coloured, moved and removed", async () => {
    const { saved, native } = await show([field("choice", "State", ["Open", "Shut", "Ajar"])], {
      state0001: "ajar0001",
    });
    await button("State: Ajar");
    await property("State", "Edit property…");
    const box = within(await dialog());
    write(box.getByRole("textbox", { name: "Option 1" }), "Wide open");
    fireEvent.click(box.getByRole("button", { name: "Colour of Wide open" }));
    fireEvent.click(box.getByRole("radio", { name: "Rose" }));
    fireEvent.click(box.getByRole("button", { name: "Move Shut up" }));
    fireEvent.click(box.getByRole("button", { name: "Remove Ajar" }));
    box.getByText("1 page will lose a value that does not fit any more.");
    fireEvent.submit(document.querySelector("form.pp-form") as Element);
    await button("State: empty");
    expect(saved()[0]?.options.map((o) => [o.name, o.color])).toEqual([
      ["Shut", "amber"],
      ["Wide open", "rose"],
    ]);
    expect(native.called("notebook_set_fields")).toHaveLength(1);
  });

  it("takes along the values that fit when its kind is changed", async () => {
    const { saved, last } = await show([field("choice", "State", ["Open"])], {
      state0001: "open0001",
    });
    await button("State: Open");
    await property("State", "Edit property…");
    fireEvent.change(within(await dialog()).getByRole("combobox"), { target: { value: "text" } });
    fireEvent.submit(document.querySelector("form.pp-form") as Element);
    await waitFor(() => expect(last()).toBe("Open"));
    await button("State: Open");
    expect(saved()[0]?.kind).toBe("text");
  });

  it("stays in the dialog when it cannot be saved", async () => {
    const { native } = await show([field("text", "Place")]);
    native.failing.add("notebook_set_fields");
    await property("Place", "Edit property…");
    write(within(await dialog()).getByRole("textbox", { name: "Name" }), "Harbour");
    fireEvent.submit(document.querySelector("form.pp-form") as Element);
    await screen.findByText("The disk is full.");
    expect(within(await dialog()).getByRole<HTMLInputElement>("textbox").value).toBe("Harbour");
  });

  it("moves, and is deleted only after asking, with a way back", async () => {
    const { saved } = await show([field("text", "Place"), field("number", "Depth")], {
      place0001: "Hull",
    });
    await button("Place: Hull");
    await property("Place", "Move down");
    await waitFor(() => expect(saved().map((f) => f.name)).toEqual(["Depth", "Place"]));
    await property("Place", "Delete property…");
    within(await dialog()).getByText(/with the values of 1 page/);
    fireEvent.click(await button("Delete property"));
    await waitFor(() => expect(saved().map((f) => f.name)).toEqual(["Depth"]));
    fireEvent.click(await button("Undo"));
    await button("Place: Hull");
    expect(saved().map((f) => f.name)).toEqual(["Depth", "Place"]);
  });
});

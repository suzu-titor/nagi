// @vitest-environment jsdom
import { fireEvent } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { cleanEditors, lineTexts, mount, press, show, type } from "./test-editor";

cleanEditors();

const boxes = (view: ReturnType<typeof mount>) =>
  [...view.contentDOM.querySelectorAll<HTMLElement>(".md-box")].map((b) => b.ariaChecked);

describe("a task", () => {
  it("is a box, and a click ticks it without moving the caret or taking undo along", () => {
    const view = mount("- [ ] Boots\n- [x] Lamp|");
    expect(boxes(view)).toEqual(["false", "true"]);
    expect(lineTexts(view)).toEqual(["Boots", "Lamp"]);
    type(view, "s");
    fireEvent.click(view.contentDOM.querySelector(".nb-task") as Element);
    expect(show(view)).toBe("- [x] Boots\n- [x] Lamps|");
    expect(press(view, "Ctrl+z")).toBe("- [ ] Boots\n- [x] Lamps|");
  });

  it("is ticked with Ctrl+Enter, one or all that are selected", () => {
    const view = mount("- [ ] On|e\n- [x] Two\n1. [ ] Three");
    expect(press(view, "Ctrl+Enter")).toBe("- [x] On|e\n- [x] Two\n1. [ ] Three");
    expect(press(view, "Ctrl+Enter")).toBe("- [ ] On|e\n- [x] Two\n1. [ ] Three");
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    press(view, "Ctrl+Enter");
    expect(view.state.doc.toString()).toBe("- [x] One\n- [x] Two\n1. [x] Three");
    press(view, "Ctrl+Enter");
    expect(view.state.doc.toString()).toBe("- [ ] One\n- [ ] Two\n1. [ ] Three");
  });

  it("is ticked also when its last word is a tag or a link, which open from their start", () => {
    const openTag = vi.fn();
    const openNote = vi.fn();
    const view = mount("- [ ] Call #harbour|\n- [ ] See [One](nagi:note/a1)", {
      openTag,
      openNote,
    });
    press(view, "Ctrl+Enter");
    expect(openTag).not.toHaveBeenCalled();
    view.dispatch({ selection: { anchor: 11 } });
    press(view, "Ctrl+Enter");
    expect(openTag).toHaveBeenCalledWith("harbour");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(press(view, "Ctrl+Enter")).toMatch(/^- \[x\] Call #harbour\n- \[x\] See .*\|$/);
    expect(openNote).not.toHaveBeenCalled();
  });

  it("goes on with an empty box after Enter, and ends with a second one", () => {
    const view = mount("- [x] Boots|");
    expect(press(view, "Enter")).toBe("- [x] Boots\n- [ ] |");
    expect(boxes(view)).toEqual(["true", "false"]);
    type(view, "Lamp");
    expect(press(view, "Enter", "Enter")).toBe("- [x] Boots\n- [ ] Lamp\n|");
    expect(press(mount("- [ ] One|"), "Enter", "Enter")).toBe("- [ ] One\n|");
    expect(press(mount("- One\n\nWords\n\n1. One|"), "Enter", "Enter")).toMatch(/1\. One\n\|$/);
  });

  it("appears as soon as its marks are typed", () => {
    const view = mount("|");
    type(view, "- [ ] ");
    expect(boxes(view)).toEqual(["false"]);
    expect(type(view, "a")).toBe("- [ ] a|");
  });

  it("loses its box first and then its dot with Backspace", () => {
    const view = mount("Before\n\n- [ ] |Boots");
    expect(press(view, "Backspace")).toBe("Before\n\n- |Boots");
    expect(press(view, "Backspace")).toBe("Before\n\n|Boots");
    expect(press(view, "Ctrl+z", "Ctrl+z")).toBe("Before\n\n- [ ] |Boots");
  });

  it("has no place for the caret before its box, also on the first line of the page", () => {
    const view = mount("- [ ] |One\n  - [ ] Two");
    expect(press(view, "ArrowLeft")).toBe("- [ ] |One\n  - [ ] Two");
    expect(press(view, "End", "ArrowRight")).toBe("- [ ] One\n  - [ ] |Two");
    expect(press(view, "Home")).toBe("- [ ] One\n  - [ ] |Two");
    expect(press(view, "ArrowLeft")).toBe("- [ ] One|\n  - [ ] Two");
    expect(press(view, "Ctrl+Home")).toBe("- [ ] |One\n  - [ ] Two");
  });

  it("is left out of what Shift+Home selects, until it is asked for", () => {
    const view = mount("- [ ] One|");
    expect(press(view, "Shift+Home")).toBe("- [ ] <One>");
    expect(press(view, "Shift+ArrowLeft")).toBe("<- [ ] One>");
  });

  it("does not leave its marks behind when Delete joins it to the line above", () => {
    const view = mount("One|\n- [ ] Two");
    expect(press(view, "Delete")).toBe("One|Two");
    const empty = mount("|\n- [ ] Two");
    expect(press(empty, "Delete")).toBe("|- [ ] Two");
  });

  it("is only written in a list, not in code or a sentence", () => {
    const view = mount("[ ] no\n\n```\n- [ ] no\n```\n\n- [y] no\n- [ ]no");
    expect(boxes(view)).toEqual([]);
    expect(press(view, "Ctrl+Enter")).not.toContain("x]");
  });
});

describe("a callout", () => {
  const kinds = (view: ReturnType<typeof mount>) =>
    [...view.contentDOM.querySelectorAll(".cm-line")].map(
      (l) => /md-kind-(\w+)/.exec(l.className)?.[1] ?? "",
    );

  it("shows its title and lines without marks, and leaves other quotes alone", () => {
    const text = "> [!tip] Look\n> Here\n\n> Quote\n> [!note] not one\n\n```\n> [!note]\n```";
    const view = mount(text);
    expect(kinds(view)).toEqual(["tip", "tip", "", "", "", "", "", "", ""]);
    expect(lineTexts(view).slice(0, 2)).toEqual(["Look", "Here"]);
    expect(view.state.doc.toString()).toBe(text);
  });

  it("says its kind when it has no title, also a kind Nagi does not know", () => {
    const view = mount("> [!warning]\n> a\n\n> [!abstract]\n> b");
    expect(lineTexts(view)).toEqual(["Warning", "a", "", "Abstract", "b"]);
    expect(kinds(view)).toEqual(["warning", "warning", "", "note", "note"]);
  });

  it("holds a line that Markdown still counts to it, and none after an empty one", () => {
    expect(kinds(mount("> [!tip]\n> a\nb\n\nc"))).toEqual(["tip", "tip", "tip", "", ""]);
    expect(kinds(mount("> [!tip]\n> a\n- b"))).toEqual(["tip", "tip", ""]);
  });

  it("joins, empties and leaves with Backspace", () => {
    const view = mount("> [!tip] Look\n> |Here\n> There");
    expect(press(view, "Backspace")).toBe("> [!tip] Look|Here\n> There");
    const bare = mount("> [!tip]\n> |Here");
    expect(press(bare, "Backspace")).toBe("> [!tip] |Here");
    const last = mount("> [!tip] Look\n> |");
    // Right under it the next words would still be part of it.
    expect(press(last, "Backspace")).toBe("> [!tip] Look\n\n|");
    const title = mount("> [!tip] |Look\n> Here");
    expect(press(title, "Backspace")).toBe("> |Look\n> Here");
  });

  it("goes on after Enter and ends after two empty lines", () => {
    const view = mount("> [!tip] Look|");
    press(view, "Enter");
    expect(type(view, "Here")).toBe("> [!tip] Look\n> Here|");
    press(view, "Enter", "Enter", "Enter");
    expect(kinds(view).at(-1)).toBe("");
    expect(view.state.doc.toString()).not.toMatch(/>\s*$/);
  });

  it("is stepped into and out of at its words", () => {
    const view = mount("Up|\n> [!tip] Look\n> Here\n\nDown");
    expect(press(view, "ArrowRight")).toContain("> [!tip] |Look");
    expect(press(view, "End", "ArrowRight")).toContain("> |Here");
    expect(press(view, "ArrowLeft")).toContain("Look|");
    expect(press(view, "Home", "ArrowLeft")).toContain("Up|");
  });
});

describe("a toggle", () => {
  const TEXT = "Up\n\n> [!toggle]- Why\n> Because.\n> So.\n\nDown";
  const mountAt = (at: string) => mount(TEXT.replace(at.replace("|", ""), at));
  const fold = (view: ReturnType<typeof mount>) =>
    view.contentDOM.querySelector<HTMLElement>(".nb-fold") as HTMLElement;

  it("hides its lines, and a click opens it in the text", () => {
    const view = mountAt("|Up");
    expect(lineTexts(view)).toEqual(["Up", "", "Why", "", "Down"]);
    fireEvent.click(fold(view));
    expect(lineTexts(view)).toEqual(["Up", "", "Why", "Because.", "So.", "", "Down"]);
    expect(view.state.doc.toString()).toBe(TEXT.replace("]-", "]+"));
    expect(press(view, "Ctrl+z").replace("|", "")).toBe(TEXT);
  });

  it("can be folded before it has a sign, and takes the caret out", () => {
    const view = mount("> [!toggle] Why\n> Beca|use.");
    fireEvent.click(fold(view));
    expect(show(view)).toBe("> [!toggle]- Why|\n> Because.");
    expect(lineTexts(view)).toEqual(["Why"]);
    expect(press(view, "Ctrl+Enter")).toBe("> [!toggle]+ Why|\n> Because.");
  });

  it("is stepped over with the arrow keys while it is folded", () => {
    const view = mountAt("Why|");
    expect(press(view, "ArrowRight")).toContain("> So.\n|\nDown");
    expect(press(view, "ArrowLeft")).toContain("Why|");
    const last = mount("> [!toggle]- Why|\n> Because.");
    expect(press(last, "ArrowRight")).toContain("Why|");
  });

  it("never loses what is hidden to a key", () => {
    const view = mountAt("Why|");
    expect(press(view, "Delete")).toBe(TEXT.replace("]- Why", "]+ Why|"));
    const enter = mountAt("Why|");
    expect(press(enter, "Enter")).toContain("> So.\n\n|\n\nDown");
    const below = mount("> [!toggle]- Why\n> Because.\n|Down");
    press(below, "Backspace");
    expect(below.state.doc.toString()).toContain("Because.");
    expect(lineTexts(below).join(" ")).toContain("Because.");
  });

  it("does not open because everything is selected", () => {
    const view = mountAt("|Up");
    press(view, "Ctrl+a");
    expect(lineTexts(view)).toHaveLength(5);
  });
});

it("stays quick in a page of ten thousand lines", () => {
  const part = "- [ ] A task\n> [!toggle]- More\n> inside\n\nWords and more words #tag\n";
  const view = mount(part.repeat(2_000));
  const started = performance.now();
  for (let n = 0; n < 20; n += 1) type(view, "a");
  // A frame has 16 ms. jsdom and a busy PC are slower than the browser, so this is generous.
  expect((performance.now() - started) / 20).toBeLessThan(120);
});

// @vitest-environment jsdom
/** Modes and their projects in the sidebar of Browse, in the whole window. */
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bench, browsing, core, desk, fillWindow, harbour, layOut, lights } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
const { closeWorkspace, openWorkspace, session, setSession, workspace } = await import(
  "../../lib/app-state"
);
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const place = (id: string) => document.querySelector<HTMLElement>(`[data-place="${id}"]`);
const head = (id: string) => place(id)?.querySelector<HTMLElement>(".pj-main") as HTMLElement;
const here = (id: string) => waitFor(() => expect(workspace()?.id).toBe(id));
const press = (key: string, more: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, bubbles: true, ...more });

beforeEach(async () => {
  core.reset();
  layOut(() => 0);
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  await waitFor(() => expect(head(harbour.id)).toBeTruthy());
});
afterEach(async () => {
  cleanup();
  setSession({ layout: "browse" });
  await closeWorkspace();
});

describe("modes at the top of the sidebar", () => {
  it("are one press away, and the open one says its name", async () => {
    const strip = within(screen.getByRole("navigation", { name: "Modes" }));
    expect(strip.getByRole("button", { name: "Work" }).textContent).toBe("Work");
    expect(strip.getByRole("button", { name: "Study" }).textContent).toBe("");
    fireEvent.click(strip.getByRole("button", { name: "Study" }));
    await here(desk.id);
    expect(button("Study").getAttribute("aria-current")).toBe("true");
    fireEvent.click(button("Internet"));
    await here(browsing.id);
  });

  it("come back to the project that was open there", async () => {
    const work = core.spaces.find((s) => s.id === "work");
    if (work) work.lastId = lights.id;
    fireEvent.click(button("Study"));
    await here(desk.id);
    core.emit("workspace:changed" as never, null as never);
    const { reload } = await import("../spaces/state");
    await reload();
    fireEvent.click(button("Work"));
    await here(lights.id);
  });

  it("open by their number, and the key before 1 goes back", async () => {
    press("@", { code: "Digit2", ctrlKey: true, shiftKey: true });
    await here(desk.id);
    press("~", { code: "Backquote", ctrlKey: true, shiftKey: true });
    await here(harbour.id);
  });
});

describe("a change of mode", () => {
  let moved: { el: Element; frames: Keyframe[] }[] = [];
  const strip = () => screen.getByRole("navigation", { name: "Modes" });
  /** Each mark stands behind the ones before it, and the open one is as wide as its name. */
  const lefts = () => {
    let left = 0;
    return new Map(
      [...strip().querySelectorAll(".mo-mark")].map((mark) => {
        const at = left;
        const width = mark.hasAttribute("aria-current") ? 100 : 30;
        left += width;
        return [mark, new DOMRect(at, 0, width, 30)] as const;
      }),
    );
  };
  beforeEach(() => {
    moved = [];
    document.documentElement.style.setProperty("--t-tab", "200ms");
    document.documentElement.style.setProperty("--t-hover", "120ms");
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(240);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const mark = this.closest(".mo-mark");
      return (mark && lefts().get(mark)) || new DOMRect(0, 0, 10, 10);
    });
    Element.prototype.animate = function (this: Element, frames: unknown) {
      moved.push({ el: this, frames: frames as Keyframe[] });
      return {
        cancel: () => {},
        finished: new Promise(() => {}),
        effect: { getTiming: () => ({ duration: 200 }) },
      } as unknown as Animation;
    };
    Element.prototype.getAnimations = () => [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, "animate");
    Reflect.deleteProperty(Element.prototype, "getAnimations");
    document.documentElement.removeAttribute("style");
  });

  it("carries the colour over, and the marks from where they stood", async () => {
    fireEvent.click(button("Study"));
    await here(desk.id);
    const colour = moved.find((m) => m.el.classList.contains("ui-glide"));
    expect(colour?.frames[0]?.transform).toMatch(/^translate\(30px, 0px\)/);
    // Study comes before Work, so Work makes room for its name.
    const work = moved.find((m) => m.el.getAttribute("data-mode-name") === "Work");
    expect(work?.frames[0]?.translate).toBe("-70px 0");
    expect(moved.some((m) => m.el.classList.contains("mo-name"))).toBe(true);
    expect(moved.some((m) => m.el.classList.contains("sb-places"))).toBe(true);
  });

  it("is only a fade with less motion", async () => {
    const media = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof matchMedia;
    document.documentElement.style.setProperty("--t-fade", "100ms");
    fireEvent.click(button("Study"));
    await here(desk.id);
    window.matchMedia = media;
    expect(moved.length).toBeGreaterThan(0);
    for (const { frames } of moved) {
      for (const frame of frames) expect(Object.keys(frame)).toEqual(["opacity"]);
    }
  });
});

describe("projects in the sidebar", () => {
  it("hold their tabs, and only the open one shows them", async () => {
    expect(place(harbour.id)?.querySelectorAll("[data-tab]")).toHaveLength(3);
    await waitFor(() => expect(head(lights.id).textContent).toContain("1 tab"));
    expect(place(lights.id)?.querySelector("[data-line]")).toBeNull();
    expect(head(harbour.id).getAttribute("aria-current")).toBe("true");
    fireEvent.click(head(lights.id));
    await here(lights.id);
    expect(head(harbour.id).getAttribute("aria-current")).toBeNull();
    expect(head(harbour.id).textContent).toContain("3 tabs");
  });

  it("show their tabs without being opened, and one press goes to a tab", async () => {
    fireEvent.click(button("Show the tabs of Pier lights"));
    const row = await waitFor(() => {
      const found = place(lights.id)?.querySelector<HTMLElement>('[data-line="lamp"]');
      if (!found) throw new Error("no row");
      return found;
    });
    expect(core.named("space_project_fold")).toEqual([{ id: lights.id, folded: false }]);
    // Looking at a list loads no page.
    expect(core.named("browser_show").some((c) => c.id === "lamp")).toBe(false);
    fireEvent.click(row);
    await here(lights.id);
    expect(session.activeTabId).toBe("lamp");
  });

  it("are walked through and ordered with the keyboard", async () => {
    head(harbour.id).focus();
    press("ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.line ?? "").toBe("tides");
    head(harbour.id).focus();
    press("ArrowDown", { altKey: true });
    await waitFor(() =>
      expect(core.named("space_project_order")).toEqual([{ ids: [lights.id, harbour.id] }]),
    );
    expect(place(lights.id)?.compareDocumentPosition(place(harbour.id) as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    head(lights.id).focus();
    press("ArrowRight");
    await waitFor(() => expect(place(lights.id)?.querySelector("[data-line]")).toBeTruthy());
    press("ArrowLeft");
    expect(place(lights.id)?.querySelector("[data-line]")).toBeNull();
  });

  it("let a tab go to another one from its menu, and take it back", async () => {
    await waitFor(() => expect(head(lights.id).textContent).toContain("1 tab"));
    fireEvent.contextMenu(place(harbour.id)?.querySelector('[data-tab="sill"]') as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to project" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pier lights" }));
    await screen.findByText("Moved 1 tab to Pier lights");
    expect(core.named("tab_move")).toEqual([{ ids: ["sill"], workspaceId: lights.id }]);
    await waitFor(() => expect(head(lights.id).textContent).toContain("2 tabs"));
    expect(place(harbour.id)?.querySelectorAll("[data-tab]")).toHaveLength(2);
    fireEvent.click(button("Undo"));
    await waitFor(() => expect(place(harbour.id)?.querySelectorAll("[data-tab]")).toHaveLength(3));
  });

  it("keep loose tabs apart from every project", async () => {
    core.tabs.push(core.tab("stray", bench.id, "https://stray.example.com/"));
    const loose = head(bench.id);
    expect(loose.textContent).toContain("No project");
    expect(place(bench.id)?.dataset.project).toBeUndefined();
    fireEvent.click(loose);
    await here(bench.id);
    await waitFor(() => expect(place(bench.id)?.querySelector('[data-tab="stray"]')).toBeTruthy());
  });
});

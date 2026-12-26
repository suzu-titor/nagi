import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageCapture, Tab, TabRuntime, Workspace } from "../../lib/contracts";
import { defaultSession } from "../../lib/session";

type Page = Partial<PageCapture> & { texts?: string[]; url?: string; title?: string };
const core = vi.hoisted(() => ({
  /** What reading a tab gives: a page, a selection, nothing, or the core's error code. */
  pages: {} as Record<string, unknown>,
  selected: {} as Record<string, unknown>,
  wait: null as Promise<void> | null,
  reads: [] as { id: string; scope: string; workspaceId: string }[],
}));
vi.mock("../../lib/ipc", async (original) => {
  const actual = await original<typeof import("../../lib/ipc")>();
  return {
    ...actual,
    on: async () => () => {},
    call: async (name: string, args: { id: string; scope: string; workspaceId: string }) => {
      if (name === "thread_create") {
        return { id: crypto.randomUUID(), workspaceId: args.workspaceId, title: "New" };
      }
      if (name === "thread_list") return [];
      if (name !== "browser_read") return null;
      core.reads.push(args);
      await core.wait;
      const all = (args.scope === "page" ? core.pages : core.selected)[args.id];
      // Several are given one after the other.
      const found = Array.isArray(all) ? all.shift() : all;
      if (typeof found === "string") throw new actual.AppError(found, "From the core.");
      return found ? structuredClone(found) : null;
    },
  };
});

const { setRuntime, setSession, setTabs, setWorkspace } = await import("../../lib/app-state");
const state = await import("./state");
const reveal = await import("./reveal");
const { askAbout, comparePages, readPage, REQUEST } = await import("./read");

const capture = (scope: "page" | "selection", tabId: string, page: Page = {}): PageCapture => {
  const texts = page.texts ?? [scope === "page" ? "The whole text.".repeat(50) : "One passage."];
  return {
    id: crypto.randomUUID(),
    tabId,
    scope,
    source: {
      url: page.url ?? `https://${tabId}.example.com/`,
      title: page.title ?? `Page ${tabId}`,
      capturedAt: 1,
    },
    blocks:
      page.blocks ??
      texts.map((text, i) => ({ id: `p${i + 1}`, kind: "paragraph", level: null, text })),
    characters: texts.join("").length,
    omitted: { truncated: false, frames: 0, fields: 0, ...page.omitted },
  };
};
const tab = (id: string, url = `https://${id}.example.com/`): Tab => ({
  ...{ id, workspaceId: "w1", url, title: `Page ${id}`, position: 0, pinned: false },
  ...{ scrollY: 0, lastActiveAt: 1 },
});
const live = (id: string, patch: Partial<TabRuntime> = {}) => ({
  ...{ id, url: `https://${id}.example.com/`, title: `Page ${id}`, favicon: null, loading: false },
  ...{
    canGoBack: false,
    canGoForward: false,
    live: true,
    audible: false,
    zoom: 1,
    error: null,
  },
  ...patch,
});
const project = (id: string, name: string) =>
  ({ id, name, path: `C:/${id}`, trusted: true }) as Workspace;
/** Holds every reading back until it is let go. */
const hold = () => {
  let go = () => {};
  core.wait = new Promise((done) => {
    go = done;
  });
  return () => {
    core.wait = null;
    go();
  };
};
const chips = () =>
  state.draft().attachments.map((a) => ("label" in a ? [a.label, a.kind, a.title] : [a.kind]));
const offers = () => [
  ...(state.notice()?.actions ?? []).map((a) => a.label),
  ...(state.notice()?.paste ? ["Paste"] : []),
];
const press = (label: string) =>
  state
    .notice()
    ?.actions.find((a) => a.label === label)
    ?.run();

beforeEach(async () => {
  core.pages = { a: capture("page", "a"), b: capture("page", "b"), c: capture("page", "c") };
  core.selected = {};
  core.wait = null;
  setWorkspace(project("w1", "Harbour"));
  setTabs(reconcile([tab("a"), tab("b"), tab("c")]));
  setRuntime(reconcile({ a: live("a"), b: live("b"), c: live("c") }));
  setSession({ activeTabId: "a", splitTabId: null, talks: defaultSession().talks });
  await state.showWorkspace();
  core.reads.length = 0;
});

describe("a question about a page", () => {
  it("is ready to send, with the page and the words, and is not sent", async () => {
    expect(await askAbout("a", "summarize")).toBe("added");
    expect(state.draft()).toMatchObject({ text: "Summarize this page", mode: "ask" });
    expect(chips()).toEqual([["S1", "page", "Page a"]]);
    expect(state.composerFocus()?.on).toBe("send");
    expect(state.runs()).toEqual([]);
  });

  it("goes the way without tools even when a build was being written", async () => {
    state.patchDraft({ mode: "build" });
    await askAbout("a", "summarize");
    expect(state.draft().mode).toBe("ask");
  });

  it("uses the selected text when there is some, says so, and offers the page", async () => {
    core.selected.a = capture("selection", "a");
    await askAbout("a", "ask");
    expect(chips()).toEqual([["S1", "selection", "Page a"]]);
    expect(state.draft().text).toBe("");
    expect(state.composerFocus()?.on).toBe("box");
    expect(state.notice()?.text).toBe("Only the selected text goes along.");
    press("Use the whole page");
    await vi.waitFor(() => expect(chips()[0]?.[1]).toBe("page"));
    expect(chips()).toHaveLength(1);
  });

  it("summarizes a long selection, but not a word that happens to be selected", async () => {
    core.selected.a = capture("selection", "a", { texts: ["word"] });
    await askAbout("a", "summarize");
    expect(chips()[0]?.[1]).toBe("page");
    core.selected.a = capture("selection", "a", { texts: ["Long enough. ".repeat(30)] });
    await askAbout("a", "summarize");
    expect(chips()[0]?.[1]).toBe("selection");
    expect(state.draft().text).toBe(REQUEST.passage);
  });

  it("takes the place of the last one that was not sent", async () => {
    await askAbout("a", "summarize");
    await askAbout("a", "summarize");
    expect(chips()).toHaveLength(1);
    expect(state.draft().text).toBe(REQUEST.page);
    core.selected.a = capture("selection", "a");
    await askAbout("a", "explain");
    expect(chips().map((c) => c[1])).toEqual(["selection"]);
    expect(state.draft().text).toBe(REQUEST.explain);
    await askAbout("b", "summarize");
    expect(chips().map((c) => c[2])).toEqual(["Page b"]);
  });

  it("never touches what the person wrote or added", async () => {
    await readPage("b", "page");
    state.patchDraft({ text: "How does this fit my plan?" });
    await askAbout("a", "summarize");
    await askAbout("a", "summarize");
    expect(chips().map((c) => c[2])).toEqual(["Page b", "Page a"]);
    expect(state.draft().text).toBe(`How does this fit my plan?\n${REQUEST.page}`);
    await askAbout("a", "ask");
    expect(state.draft().text).toBe("How does this fit my plan?");
  });
});

describe("when a page can't be read", () => {
  const cases: [string, () => void, RegExp, string[]][] = [
    [
      "a tab that is not loaded",
      () => {
        core.pages.b = "unavailable";
        setRuntime("b", "live", false);
      },
      /^“Page b” is not loaded\./,
      ["Open the tab", "Try again"],
    ],
    [
      "a page that is still loading",
      () => {
        core.pages.b = "unreadable";
        setRuntime("b", "loading", true);
      },
      /still loading/,
      ["Try again"],
    ],
    [
      "a scanned PDF",
      () => {
        core.pages.b = "pdf_scanned";
      },
      /is a scan, a picture without text.*paste it here/,
      ["Paste"],
    ],
    [
      "a page without text",
      () => {
        core.pages.b = "unreadable";
      },
      /has no text that Nagi can read.*paste it here/,
      ["Try again", "Paste"],
    ],
    [
      "a page that failed to load",
      () => {
        core.pages.b = "unavailable";
        setRuntime("b", "error", { code: "dns", message: "x" });
      },
      /did not load/,
      ["Try again"],
    ],
    [
      "a page that moved on meanwhile",
      () => {
        core.pages.b = "page_changed";
      },
      /changed while Nagi was reading it\. Nothing was added/,
      ["Try again"],
    ],
    [
      "a safety warning page",
      () => {
        core.pages.b = "warning_page";
        setRuntime("b", "warning", true);
      },
      /showing a safety warning, not the site\. Nothing was read/,
      [],
    ],
  ];
  it("reads a page again that was just arriving", async () => {
    core.pages.a = ["page_changed", capture("page", "a")];
    expect(await readPage("a", "page")).toBe(true);
    expect(core.reads).toHaveLength(2);
  });

  it("does not read what came after the page it was asked about", async () => {
    core.pages.a = "page_changed";
    core.wait = Promise.resolve().then(() => setRuntime("a", "url", "https://other.example.com/"));
    expect(await readPage("a", "page")).toBe(false);
    expect(core.reads).toHaveLength(1);
  });

  it.each(cases)("%s: says what happened and what to do", async (_, arrange, says, ways) => {
    arrange();
    expect(await askAbout("b", "summarize")).toBe("failed");
    expect(state.notice()?.text).toMatch(says);
    expect(offers()).toEqual(ways);
    // A request about a page that is not there would be misleading.
    expect(state.draft()).toMatchObject({ text: "", attachments: [] });
  });

  it("nothing is selected: offers another try and the whole page", async () => {
    expect(await askAbout("a", "explain")).toBe("failed");
    expect(state.notice()?.text).toMatch(/^Nothing is selected/);
    expect(offers()).toEqual(["Try again", "Use the whole page"]);
    core.selected.a = capture("selection", "a");
    press("Try again");
    await vi.waitFor(() => expect(state.draft().text).toBe(REQUEST.explain));
    expect(state.notice()).toBeNull();
  });

  it("opens a sleeping tab when asked to", async () => {
    const open = vi.fn(async () => {});
    reveal.onRevealPage(open);
    core.pages.b = "unavailable";
    setRuntime("b", "live", false);
    await readPage("b", "page");
    press("Open the tab");
    expect(open).toHaveBeenCalledWith(null, "b");
    // Opening it is only half of what was asked for.
    await vi.waitFor(() => expect(state.notice()?.text).toMatch(/^“Page b” is open/));
    core.pages.b = capture("page", "b");
    press("Try again");
    await vi.waitFor(() => expect(chips().map((c) => c[2])).toEqual(["Page b"]));
  });

  it("says where a long page was cut, and how to add a later part", async () => {
    core.pages.a = capture("page", "a", {
      blocks: [
        { id: "p1", kind: "heading", level: 2, text: "Part four" },
        { id: "p2", kind: "paragraph", level: null, text: "Words" },
      ],
      omitted: { truncated: true, frames: 0, fields: 0 },
    });
    expect(await askAbout("a", "summarize")).toBe("added");
    expect(state.notice()?.text).toMatch(/too long.*as far as “Part four”/);
    expect(offers()).toEqual(["Add the selected text"]);
  });

  it("speaks up about frames only when the page is nearly empty without them", async () => {
    const frames = { truncated: false, frames: 2, fields: 0 };
    core.pages.a = capture("page", "a", { omitted: frames });
    await readPage("a", "page");
    expect(state.notice()).toBeNull();
    core.pages.b = capture("page", "b", { texts: ["Menu"], omitted: frames });
    await readPage("b", "page");
    expect(state.notice()?.text).toMatch(/embedded frame/);
    expect(offers()).toEqual(["Paste"]);
  });
});

describe("going somewhere else while a page is read", () => {
  it("adds nothing to another project, and says which one was left", async () => {
    const go = hold();
    const reading = askAbout("a", "summarize");
    setWorkspace(project("w2", "Lights"));
    await state.showWorkspace();
    go();
    expect(await reading).toBe("left");
    expect(state.draft()).toMatchObject({ text: "", attachments: [] });
    expect(state.notice()?.text).toMatch(/You left Harbour/);
    expect(core.reads.every((r) => r.workspaceId === "w1")).toBe(true);
  });

  it("adds nothing to another conversation, also when the reading fails", async () => {
    const go = hold();
    core.pages.a = "page_changed";
    const reading = readPage("a", "page");
    await state.newThread();
    go();
    expect(await reading).toBe(false);
    expect(chips()).toEqual([]);
    expect(state.notice()?.text).toMatch(/opened another conversation/);
  });
});

describe("comparing tabs", () => {
  it("gives every page a label of its own, in the order chosen", async () => {
    expect(await comparePages(["b", "a", "c"])).toBe("added");
    expect(chips()).toEqual([
      ["S1", "page", "Page b"],
      ["S2", "page", "Page a"],
      ["S3", "page", "Page c"],
    ]);
    expect(state.draft().text).toBe(REQUEST.compare);
    expect(state.turn().problem).toBeNull();
    expect(state.notice()).toBeNull();
  });

  it("names the tabs that could not be read and goes on with the rest", async () => {
    core.pages.c = "unavailable";
    setRuntime("c", "live", false);
    await comparePages(["a", "b", "c"]);
    expect(chips().map((c) => c[2])).toEqual(["Page a", "Page b"]);
    expect(state.notice()?.text).toBe("“Page c” is not loaded, so it is not part of this.");
    expect(offers()).toEqual(["Open the tab", "Try again"]);
  });

  it("prepares nothing with only one page left", async () => {
    core.pages.b = "unreadable";
    expect(await comparePages(["a", "b"])).toBe("failed");
    expect(state.draft()).toMatchObject({ text: "", attachments: [] });
    expect(state.notice()?.text).toMatch(/needs two pages\. “Page b” has no text/);
  });

  it("shares the room between long pages, so the message can still be sent", async () => {
    const texts = Array.from({ length: 120 }, () => "x".repeat(1_000));
    for (const id of ["a", "b", "c"]) core.pages[id] = capture("page", id, { texts });
    await comparePages(["a", "b", "c"]);
    expect(state.turn().problem).toBeNull();
    const kept = state.draft().attachments.map((a) => ("blocks" in a ? a.blocks.length : 0));
    expect(new Set(kept).size).toBe(1);
    expect(kept[0]).toBeGreaterThan(40);
    expect(state.notice()?.text).toMatch(/Only the first part of “Page a”, “Page b” and “Page c”/);
  });

  it("does not bring along a page from an earlier command", async () => {
    await askAbout("c", "summarize");
    await comparePages(["a", "b"]);
    expect(chips().map((c) => c[2])).toEqual(["Page a", "Page b"]);
  });
});

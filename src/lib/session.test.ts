import { describe, expect, it } from "vitest";
import type { SessionState } from "./contracts";
import { defaultSession, normalizeSession } from "./session";

describe("normalizeSession", () => {
  it("round-trips a saved session, including unsaved files and what was open", () => {
    const s = defaultSession();
    s.layout = "build";
    s.drafts["src/a.ts"] = { text: "unsaved", baseHash: "h" };
    s.talks.browse = { ...s.talks.browse, threadId: "t1", filter: "all", provider: "claude" };
    s.buildTool = "terminal";
    s.openNotebookId = "b1";
    s.notebookFull = true;
    s.panels.build.split = 0.3;
    expect(normalizeSession(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("keeps messages that were put aside, and drops what is none", () => {
    const kept = { id: "a", at: 3, text: "Later", attachments: [] };
    const aside = [kept, { id: "b", text: 4 }, null, { ...kept, id: "c", at: "soon" }];
    const saved = { version: 1, aside } as unknown as SessionState;
    expect(normalizeSession(saved).aside).toEqual([kept, { ...kept, id: "c", at: 0 }]);
    expect(normalizeSession({ version: 1 } as SessionState).aside).toEqual([]);
  });

  it("drops a tool and side panels that the saved layout cannot show", () => {
    const s = normalizeSession({
      version: 1,
      buildTool: "review",
      buildView: { main: "editor", side: null },
      composer: { text: "old" },
      panels: {
        build: { rightPanel: "agent" },
        browse: { rightPanel: "review" },
        research: { rightPanel: "agent" },
      },
    } as unknown as SessionState);
    expect(s.buildTool).toBeNull();
    expect(s.panels.build.rightPanel).toBeNull();
    expect(s.panels.browse.rightPanel).toBeNull();
    expect(s.panels.research.rightPanel).toBe("agent");
    expect(s).not.toHaveProperty("buildView");
    expect(s).not.toHaveProperty("composer");
  });

  it("repairs missing and out-of-range values", () => {
    const broken = {
      version: 1,
      layout: "nope",
      panels: { browse: { rail: 9999, split: Number.NaN } },
    } as unknown as SessionState;
    const s = normalizeSession(broken);
    expect(s.layout).toBe("browse");
    expect(s.panels.browse.rail).toBe(360);
    expect(s.panels.browse.split).toBe(0.5);
    expect(s.drafts).toEqual({});
  });

  it("returns to the open research, and to its start when the saved place makes no sense", () => {
    const at = (research: object) =>
      normalizeSession({ ...defaultSession(), research } as SessionState).research;
    const reading = { id: "r", view: "reader", sourceId: "s", beside: [], list: "highlights" };
    expect(at(reading)).toEqual(reading);
    expect(at({ ...reading, sourceId: null }).view).toBe("desk");
    expect(at({ ...reading, view: "compare", beside: ["s"] }).view).toBe("desk");
    expect(at({ ...reading, id: null })).toEqual(defaultSession().research);
    expect(at({ id: null, view: "page" }).view).toBe("page");
  });

  it("starts fresh for an unknown version or no saved state", () => {
    expect(normalizeSession(null)).toEqual(defaultSession());
    expect(normalizeSession({ version: 2 } as unknown as SessionState)).toEqual(defaultSession());
  });

  it("never shares default panel objects between sessions", () => {
    const a = defaultSession();
    a.panels.browse.rail = 300;
    expect(defaultSession().panels.browse.rail).toBe(236);
  });
});

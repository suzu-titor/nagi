import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionState } from "../../lib/contracts";
import { normalizeSession } from "../../lib/session";
import {
  canSplit,
  clampSize,
  fitColumns,
  fitSplit,
  LIMITS,
  largestColumn,
  splitRange,
} from "./panels";
import { dropAt, linesOf, neighbour, sortTabs, stepGroup, stepTab } from "./reorder";
import { comboFromEvent, normalizeCombo, runCombo, shortcutFor } from "./shortcuts";
import {
  isHttps,
  isInsecure,
  isLoopbackHttp,
  searchUrlProblem,
  siteLetter,
  siteName,
  siteUrl,
  tileTabs,
  when,
} from "./sites";

describe("shortcuts", () => {
  const event = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) => ({
    key,
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  });

  it("covers every documented combo", () => {
    const combos = ["ctrl+l", "ctrl+t", "ctrl+w", "ctrl+shift+t", "ctrl+k", "ctrl+tab"];
    combos.push(
      "ctrl+shift+tab",
      "ctrl+r",
      "f5",
      "alt+left",
      "alt+right",
      "f6",
      "ctrl+\\",
      "ctrl+j",
      "ctrl+b",
    );
    for (let n = 1; n <= 9; n++) combos.push(`ctrl+${n}`);
    for (const combo of combos) expect(shortcutFor(combo), combo).toBeDefined();
    expect(shortcutFor("ctrl+s")).toBeUndefined();
    expect(shortcutFor("l")).toBeUndefined();
  });

  it("ignores case, order and key name differences", () => {
    expect(normalizeCombo("Shift+Ctrl+T")).toBe("ctrl+shift+t");
    expect(normalizeCombo("Alt+ArrowLeft")).toBe("alt+left");
    expect(normalizeCombo("Control+Backslash")).toBe("ctrl+\\");
  });

  it("reads events by physical key where layouts differ", () => {
    expect(comboFromEvent(event("T", "KeyT", { ctrlKey: true, shiftKey: true }))).toBe(
      "ctrl+shift+t",
    );
    expect(comboFromEvent(event("&", "Digit1", { ctrlKey: true }))).toBe("ctrl+1");
    expect(comboFromEvent(event("#", "Backslash", { ctrlKey: true }))).toBe("ctrl+\\");
    // Plus and minus, on the number pad and where a German keyboard has them.
    for (const code of ["NumpadAdd", "BracketRight", "Equal"])
      expect(comboFromEvent(event("+", code, { ctrlKey: true }))).toBe("ctrl+=");
    for (const code of ["NumpadSubtract", "Slash", "Minus"])
      expect(comboFromEvent(event("-", code, { ctrlKey: true }))).toBe("ctrl+-");
  });

  it("reports an unhandled combo when no shell is mounted", () => {
    expect(runCombo("ctrl+l")).toBe(false);
  });
});

describe("panels", () => {
  it("keeps the same limits as the saved session", () => {
    const at = (value: number) =>
      normalizeSession({
        version: 1,
        panels: { browse: { rail: value, right: value, bottom: value, split: value } },
      } as unknown as SessionState).panels.browse;
    for (const key of ["rail", "right", "bottom", "split"] as const) {
      expect(at(-1)[key]).toBe(LIMITS[key][0]);
      expect(at(1e6)[key]).toBe(LIMITS[key][1]);
      expect(clampSize(key, 1e6)).toBe(LIMITS[key][1]);
    }
  });

  it("leaves sizes alone when they fit", () => {
    expect(fitColumns(1280, 220, [400])).toEqual({ rail: 220, panels: [400] });
    expect(fitColumns(1280, 0, [])).toEqual({ rail: 0, panels: [] });
  });

  it("shrinks a side panel first, then the rail, and never the document below 360", () => {
    expect(fitColumns(1000, 240, [600])).toEqual({ rail: 240, panels: [384] });
    const tight = fitColumns(880, 360, [900]);
    expect(tight.panels).toEqual([300]);
    expect(880 - tight.rail - 300 - 16).toBeGreaterThanOrEqual(360);
  });

  it("takes from two panels as much as each has to spare", () => {
    const { rail, panels } = fitColumns(1400, 240, [600, 400]);
    expect(rail).toBe(240);
    // 224 too much, from 300 spare on one side and 100 on the other.
    expect(panels).toEqual([432, 344]);
  });

  it("limits a drag to the room that is left", () => {
    expect(largestColumn("right", 1280, [220])).toBe(684);
    expect(largestColumn("rail", 1920, [])).toBe(360);
    expect(largestColumn("right", 700, [300])).toBe(300);
  });

  it("keeps both halves of a split usable", () => {
    expect(canSplit(488)).toBe(true);
    expect(canSplit(487)).toBe(false);
    expect(fitSplit(608, 0.2)).toBeCloseTo(0.4);
    expect(splitRange(2000)).toEqual([0.2, 0.8]);
  });
});

describe("tab order", () => {
  const tabs = sortTabs([
    { id: "c", pinned: false, position: 2 },
    { id: "a", pinned: false, position: 1 },
    { id: "p", pinned: true, position: 5 },
    { id: "d", pinned: false, position: 3 },
  ]);

  it("puts pinned tabs first", () => {
    expect(tabs.map((t) => t.id)).toEqual(["p", "a", "c", "d"]);
  });

  it("moves pinned and other tabs among their own", () => {
    expect(stepTab(tabs, "d", -1)?.ids).toEqual(["p", "a", "d", "c"]);
    expect(stepTab(tabs, "a", -1)).toBeNull();
    expect(stepTab(tabs, "p", 1)).toBeNull();
    expect(stepTab(tabs, "d", 1)).toBeNull();
    expect(stepTab(tabs, "missing", 1)).toBeNull();
  });

  it("cycles with wrapping", () => {
    expect(neighbour(tabs, "d", 1)).toBe("p");
    expect(neighbour(tabs, "p", -1)).toBe("d");
    expect(neighbour([], null, 1)).toBeNull();
  });
});

describe("tab groups", () => {
  const make = (order: string) =>
    order.split(" ").map((word, position) => {
      const [id = "", groupId = null] = word.split(":");
      return {
        id,
        pinned: groupId === "pin",
        position,
        groupId: groupId === "pin" ? null : groupId,
      };
    });
  /** "a b:g" is the tab a, then the tab b in the group g. */
  const show = (to: { ids: string[]; groups: (string | null)[] } | null | undefined) =>
    to?.ids.map((id, i) => (to.groups[i] ? `${id}:${to.groups[i]}` : id)).join(" ") ?? null;
  const none = new Set<string>();

  it("stand together, where the first tab of the group is", () => {
    expect(sortTabs(make("a b:g c d:g e")).map((t) => t.id)).toEqual(["a", "b", "d", "c", "e"]);
  });

  it("are entered and left one step at a time", () => {
    const tabs = make("a b:g c:g d");
    expect(show(stepTab(tabs, "a", 1))).toBe("a:g b:g c:g d");
    expect(show(stepTab(tabs, "d", -1))).toBe("a b:g c:g d:g");
    expect(show(stepTab(tabs, "b", 1))).toBe("a c:g b:g d");
    expect(show(stepTab(tabs, "b", -1))).toBe("a b c:g d");
    expect(show(stepTab(tabs, "c", 1))).toBe("a b:g c d");
    expect(show(stepTab(make("a b:g"), "b", 1))).toBe("a b");
  });

  it("are passed whole when folded, or by another group", () => {
    const tabs = make("p:pin a b:g c:g d:h e");
    expect(show(stepTab(tabs, "a", 1, new Set(["g"])))).toBe("p b:g c:g a d:h e");
    expect(show(stepGroup(tabs, "g", 1))).toBe("p a d:h b:g c:g e");
    expect(show(stepGroup(tabs, "h", -1))).toBe("p a d:h b:g c:g e");
    expect(show(stepGroup(tabs, "g", -1))).toBe("p b:g c:g a d:h e");
    expect(stepGroup(make("p:pin b:g"), "g", -1)).toBeNull();
    expect(stepGroup(tabs, "nobody", 1)).toBeNull();
  });

  describe("under the pointer", () => {
    /** Drags a line, 32 pixels each, by a number of lines. */
    const drag = (order: string, what: string, by: number, folded = none) => {
      const tabs = make(order);
      const lines = linesOf(tabs, folded);
      const at = lines.findIndex((l) => ("group" in l ? `#${l.group}` : l.tab) === what);
      const extents = lines.map((_, i) => ({ start: i * 32, size: 32 }));
      return dropAt(tabs, lines, extents, folded, at, by * 32);
    };

    it("a tab let go between the lines of a group goes in", () => {
      // Lines: a, #g, b, c, d.
      expect(show(drag("a b:g c:g d", "d", -1).result)).toBe("a b:g d:g c:g");
      expect(show(drag("a b:g c:g d", "a", 1).result)).toBe("a:g b:g c:g d");
      expect(show(drag("a b:g c:g d", "a", 2).result)).toBe("b:g a:g c:g d");
    });

    it("the end of a group is in it, and a little further is out", () => {
      expect(show(drag("a b:g c:g d", "d", -0.3).result)).toBe("a b:g c:g d:g");
      expect(drag("a b:g c:g d", "d", -0.1).result).toBeNull();
      expect(show(drag("a b:g c:g d", "c", 0.45).result)).toBe("a b:g c d");
      expect(drag("a b:g c:g d", "c", 0.1).result).toBeNull();
      expect(show(drag("a b:g c:g", "c", 5).result)).toBe("a b:g c");
    });

    it("a folded group is passed and not entered", () => {
      const folded = new Set(["g"]);
      // Lines: a, #g, d.
      expect(show(drag("a b:g c:g d", "a", 1, folded).result)).toBe("b:g c:g a d");
      expect(show(drag("a b:g c:g d", "d", -1, folded).result)).toBe("a d b:g c:g");
      expect(drag("a b:g c:g d", "d", 0, folded).group).toBeNull();
    });

    it("a group goes along with its tabs, and never into another", () => {
      // Lines: a, #g, b, c, #h, d, e.
      const down = drag("a b:g c:g d:h e", "#g", 2);
      expect(show(down.result)).toBe("a d:h b:g c:g e");
      expect(down.shifts).toEqual([0, 64, 64, 64, -96, -96, 0]);
      expect(show(drag("a b:g c:g d:h e", "#h", -2.4).result)).toBe("a d:h b:g c:g e");
      expect(show(drag("a b:g c:g d:h e", "#h", -9).result)).toBe("d:h a b:g c:g e");
    });

    it("pinned tabs keep their end of the list", () => {
      expect(show(drag("p:pin q:pin a b", "a", -5).result)).toBeNull();
      expect(show(drag("p:pin q:pin a b", "p", 5).result)).toBe("q p a b");
    });

    it("keeps hidden pinned tabs first when stepping and dragging", () => {
      const dragWithHidden = (
        order: string,
        what: string,
        by: number,
        hidden: Set<string>,
        folded = none,
      ) => {
        const tabs = make(order);
        const lines = linesOf(tabs, folded, hidden);
        const at = lines.findIndex((l) => ("group" in l ? `#${l.group}` : l.tab) === what);
        const extents = lines.map((_, i) => ({ start: i * 32, size: 32 }));
        return dropAt(tabs, lines, extents, folded, at, by * 32);
      };

      const hidden = new Set(["p"]);
      const tabs = make("p:pin a b c");
      expect(linesOf(tabs, none, hidden)).toEqual([{ tab: "a" }, { tab: "b" }, { tab: "c" }]);
      expect(stepTab(tabs, "a", -1, none, hidden)).toBeNull();
      expect(show(stepTab(tabs, "a", 1, none, hidden))).toBe("p b a c");
      expect(show(stepTab(tabs, "b", -1, none, hidden))).toBe("p b a c");

      // Dragging unpinned tabs never places them ahead of the hidden pinned tab.
      expect(show(dragWithHidden("p:pin a b c", "b", -1, hidden).result)).toBe("p b a c");
      expect(show(dragWithHidden("p:pin a b c", "a", 1, hidden).result)).toBe("p b a c");
      expect(dragWithHidden("p:pin a b c", "a", -5, hidden).result).toBeNull();

      // Dragging into, out of and past groups with a hidden pinned tab.
      const folded = new Set(["g"]);
      expect(show(dragWithHidden("p:pin a b:g c:g d", "a", 1, hidden, folded).result)).toBe(
        "p b:g c:g a d",
      );
      expect(show(dragWithHidden("p:pin a b:g c:g d", "d", -1, hidden, folded).result)).toBe(
        "p a d b:g c:g",
      );
      expect(show(dragWithHidden("p:pin a b:g c:g d", "d", -0.3, hidden).result)).toBe(
        "p a b:g c:g d:g",
      );
      expect(show(dragWithHidden("p:pin a b:g c:g d", "#g", -1, hidden).result)).toBe(
        "p b:g c:g a d",
      );

      // Visible pinned tabs step and drag over hidden pinned tabs without drifting on a nudge.
      const hiddenTwo = new Set(["p1", "p3"]);
      const mixed = make("p1:pin p2:pin p3:pin p4:pin a");
      expect(stepTab(mixed, "p2", -1, none, hiddenTwo)).toBeNull();
      expect(show(stepTab(mixed, "p2", 1, none, hiddenTwo))).toBe("p1 p3 p4 p2 a");
      expect(show(stepTab(mixed, "p4", -1, none, hiddenTwo))).toBe("p1 p4 p2 p3 a");
      expect(stepTab(mixed, "p4", 1, none, hiddenTwo)).toBeNull();
      expect(
        dragWithHidden("p1:pin p2:pin p3:pin p4:pin a", "p2", 0.1, hiddenTwo).result,
      ).toBeNull();
      expect(show(dragWithHidden("p1:pin p2:pin p3:pin p4:pin a", "p2", 1, hiddenTwo).result)).toBe(
        "p1 p3 p4 p2 a",
      );
      expect(
        show(dragWithHidden("p1:pin p2:pin p3:pin p4:pin a", "p4", -1, hiddenTwo).result),
      ).toBe("p1 p4 p2 p3 a");
    });
  });
});

describe("sites", () => {
  afterEach(() => vi.useRealTimers());

  it("completes addresses and refuses unsafe ones", () => {
    expect(siteUrl("example.com/a")).toBe("https://example.com/a");
    expect(siteUrl("localhost:3000")).toBe("http://localhost:3000/");
    expect(siteUrl("http://example.com")).toBe("http://example.com/");
    for (const bad of ["", "two words", "javascript:alert(1)", "file:///c:/x", "word"]) {
      expect(siteUrl(bad), bad).toBeNull();
    }
  });

  it("names and marks sites", () => {
    expect(siteName("https://www.example.com/a?b")).toBe("example.com");
    expect(siteName("nagi:newtab")).toBe("");
    expect(siteLetter("https://www.example.com", "")).toBe("E");
    expect(isInsecure("http://example.com")).toBe(true);
    expect(isInsecure("http://localhost:3000")).toBe(false);
    expect(isHttps("https://example.com")).toBe(true);
    expect(isHttps("http://localhost:3000")).toBe(false);
    expect(isLoopbackHttp("http://localhost:3000")).toBe(true);
    expect(isLoopbackHttp("http://127.0.0.1:5173/")).toBe(true);
    expect(isLoopbackHttp("https://localhost:3000")).toBe(false);
  });

  it("checks search addresses", () => {
    expect(searchUrlProblem("https://example.com/?q=%s")).toBeNull();
    expect(searchUrlProblem("https://example.com/")).toContain("%s");
    expect(searchUrlProblem("http://example.com/?q=%s")).toContain("https://");
  });

  it("matches at most one pinned tab per tile by current site", () => {
    const sites = [
      { id: "s1", url: "https://example.com/" },
      { id: "s2", url: "https://docs.example.org/" },
    ];
    const list = [
      { id: "p1", pinned: true, url: "https://www.example.com/a" },
      { id: "p2", pinned: true, url: "https://example.com/b" },
      { id: "u1", pinned: false, url: "https://docs.example.org/intro" },
      { id: "n1", pinned: true, url: "nagi:newtab" },
    ];
    // First pinned tab on example.com stands behind s1; second pinned tab and unpinned tab stay in list.
    expect([...tileTabs(list, sites)]).toEqual([["s1", "p1"]]);
    // When p1 navigates to another site, p2 takes s1 and p1 returns to the list.
    const moved = { p1: "https://elsewhere.test/" };
    expect([...tileTabs(list, sites, (t) => moved[t.id as keyof typeof moved] ?? t.url)]).toEqual([
      ["s1", "p2"],
    ]);
    // Removing or editing the tile releases its tab.
    expect([...tileTabs(list, [])]).toEqual([]);
    expect([...tileTabs(list, [{ id: "s1", url: "https://other.test/" }])]).toEqual([]);
    // Two tiles for the same site never claim the same tab twice.
    expect([
      ...tileTabs(
        [{ id: "p1", pinned: true, url: "https://example.com/" }],
        [
          { id: "s1", url: "https://example.com/" },
          { id: "s2", url: "https://example.com/sub" },
        ],
      ),
    ]).toEqual([["s1", "p1"]]);
  });

  it("describes recent times in words", () => {
    const now = new Date(2026, 4, 20, 12).getTime();
    expect(when(new Date(2026, 4, 20, 9, 5).getTime(), now)).toMatch(/^today at /);
    expect(when(new Date(2026, 4, 19, 23).getTime(), now)).toMatch(/^yesterday at /);
    expect(when(new Date(2026, 1, 3).getTime(), now)).not.toContain("2026");
  });
});

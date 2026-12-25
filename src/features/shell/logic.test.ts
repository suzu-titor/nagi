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
import { moveTab, neighbour, sortTabs } from "./reorder";
import { comboFromEvent, normalizeCombo, runCombo, shortcutFor } from "./shortcuts";
import {
  isHttps,
  isInsecure,
  isLoopbackHttp,
  searchUrlProblem,
  siteLetter,
  siteName,
  siteUrl,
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

  it("moves within a group only", () => {
    expect(moveTab(tabs, "d", -1)).toEqual(["p", "a", "d", "c"]);
    expect(moveTab(tabs, "d", -9)).toEqual(["p", "d", "a", "c"]);
    expect(moveTab(tabs, "a", -1)).toBeNull();
    expect(moveTab(tabs, "p", 1)).toBeNull();
    expect(moveTab(tabs, "missing", 1)).toBeNull();
  });

  it("cycles with wrapping", () => {
    expect(neighbour(tabs, "d", 1)).toBe("p");
    expect(neighbour(tabs, "p", -1)).toBe("d");
    expect(neighbour([], null, 1)).toBeNull();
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

  it("describes recent times in words", () => {
    const now = new Date(2026, 4, 20, 12).getTime();
    expect(when(new Date(2026, 4, 20, 9, 5).getTime(), now)).toMatch(/^today at /);
    expect(when(new Date(2026, 4, 19, 23).getTime(), now)).toMatch(/^yesterday at /);
    expect(when(new Date(2026, 1, 3).getTime(), now)).not.toContain("2026");
  });
});

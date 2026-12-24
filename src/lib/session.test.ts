import { describe, expect, it } from "vitest";
import type { SessionState } from "./contracts";
import { defaultSession, normalizeSession } from "./session";

describe("normalizeSession", () => {
  it("round-trips a saved session, including drafts and attachments", () => {
    const s = defaultSession();
    s.layout = "build";
    s.drafts["src/a.ts"] = { text: "unsaved", baseHash: "h" };
    s.composer = {
      text: "rename it",
      attachments: [{ kind: "note", id: "n", title: "T", content: "ü\nline", source: null }],
      detachedRunId: "r1",
    };
    expect(normalizeSession(JSON.parse(JSON.stringify(s)))).toEqual(s);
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

  it("starts fresh for an unknown version or no saved state", () => {
    expect(normalizeSession(null)).toEqual(defaultSession());
    expect(normalizeSession({ version: 2 } as unknown as SessionState)).toEqual(defaultSession());
  });

  it("never shares default panel objects between sessions", () => {
    const a = defaultSession();
    a.panels.browse.rail = 300;
    expect(defaultSession().panels.browse.rail).toBe(220);
  });
});

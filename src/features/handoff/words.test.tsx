// @vitest-environment jsdom
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { setWorkspaces } from "../../lib/app-state";
import type { Handoff } from "../../lib/commands/handoffs";
import { HandoffCard } from "./HandoffCard";
import { saying } from "./words";

const sample = (patch: Partial<Handoff> = {}): Handoff => ({
  id: "h1",
  fromThreadId: "t1",
  kind: "research",
  text: "Check herbs",
  workspaceId: "w1",
  threadId: "t2",
  researchId: null,
  state: "working",
  createdAt: 1,
  detail: {
    title: "Herb checklist page",
    step: "read",
    runId: null,
    needs: null,
    problem: null,
    engine: null,
    searches: [],
    pages: [],
    who: { provider: "claude", model: null, effort: null },
    noteId: null,
    serviceId: null,
    next: null,
  },
  ...patch,
});

afterEach(() => {
  cleanup();
  setWorkspaces([]);
});

describe("handoff status wording", () => {
  it("avoids repeating 'reading' before any page has been kept", () => {
    const three = sample({
      detail: {
        ...sample().detail,
        pages: [
          { url: "https://a.example", title: "A", state: "reading", sourceId: null, why: null },
          { url: "https://b.example", title: "B", state: "reading", sourceId: null, why: null },
          { url: "https://c.example", title: "C", state: "reading", sourceId: null, why: null },
        ],
      },
    });
    expect(saying(three)).toBe("Reading 3 pages");

    const mixed = sample({
      detail: {
        ...sample().detail,
        pages: [
          { url: "https://a.example", title: "A", state: "reading", sourceId: null, why: null },
          { url: "https://b.example", title: "B", state: "failed", sourceId: null, why: null },
        ],
      },
    });
    expect(saying(mixed)).toBe("Reading pages, 1 page in progress, 1 failed");

    const kept = sample({
      detail: {
        ...sample().detail,
        pages: [
          { url: "https://a.example", title: "A", state: "kept", sourceId: "s1", why: null },
          { url: "https://b.example", title: "B", state: "failed", sourceId: null, why: null },
        ],
      },
    });
    expect(saying(kept)).toBe("Reading pages, 1 page kept, 1 failed");
  });

  it("omits redundant project suffix when a build card already shares the project name", () => {
    setWorkspaces([
      {
        id: "w1",
        name: "Herb checklist page",
        path: "C:/projects/herb",
        trusted: true,
        createdAt: 1,
        lastOpenedAt: 1,
      },
    ]);
    const build = sample({ kind: "build", state: "done" });
    render(() => <HandoffCard item={build} onOpenUrl={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe("Finished");

    cleanup();
    const renamed = sample({
      kind: "build",
      state: "done",
      detail: { ...sample().detail, title: "Add mint" },
    });
    render(() => <HandoffCard item={renamed} onOpenUrl={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe("Finished, in Herb checklist page");
  });
});

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectionCapture } from "../../lib/contracts";
import { backend, notebook, project } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../conversation", () => ({ sourceId: () => "abcd1234" }));

import { session, setSession, setWorkspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { keepSelection, passageToMarkdown, titleFromPassage } from "./keep-selection";

const capture = (text: string): SelectionCapture => ({
  tabId: "t1",
  text,
  truncated: false,
  source: { url: "https://example.com/p", title: "Page", capturedAt: 10 },
});

describe("keepSelection", () => {
  const native = backend([notebook("b1"), notebook("b2")], []);
  beforeEach(() => {
    vi.mocked(call).mockImplementation(native.call as unknown as typeof call);
    setWorkspace(project("w1"));
  });

  it("quotes the passage in the open notebook and cites where it came from", async () => {
    setSession({ openNotebookId: "b2", openNoteId: null });
    const text = "Hello 👋\r\n漢字とかな\r\ncafe\u0301 line";
    const note = await keepSelection(capture(text));
    expect(note.notebookId).toBe("b2");
    expect(note.title).toBe("Hello 👋 漢字とかな cafe\u0301 line");
    expect(note.body).toBe("> Hello 👋\n> 漢字とかな\n> cafe\u0301 line[^abcd1234]\n");
    expect(note.sources).toEqual([{ ...capture("").source, id: "abcd1234", excerpt: text }]);
    expect(session.openNoteId).toBe(note.id);
  });

  it("leaves the page open that someone is writing in", async () => {
    setSession({ openNotebookId: "b1", openNoteId: "mine" });
    const note = await keepSelection(capture("Kept"));
    expect(note.notebookId).toBe("b1");
    expect([session.openNotebookId, session.openNoteId]).toEqual(["b1", "mine"]);
  });

  it("keeps at most 2,000 characters of a long passage as the excerpt", async () => {
    const note = await keepSelection(capture("🌊".repeat(3_000)));
    expect([...(note.sources[0]?.excerpt ?? "")]).toHaveLength(2_000);
    expect([...note.body].filter((c) => c === "🌊")).toHaveLength(3_000);
  });

  it("quotes empty lines, and names a passage without words", () => {
    expect(passageToMarkdown("one\n\ntwo\n")).toBe("> one\n>\n> two");
    expect(titleFromPassage("  ")).toBe("Kept passage");
  });
});

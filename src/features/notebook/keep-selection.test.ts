import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note, SelectionCapture } from "../../lib/contracts";

vi.mock("../../lib/app-state", () => ({
  workspace: vi.fn(),
}));

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(),
  AppError: class AppError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "AppError";
    }
  },
}));

import { workspace } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import { keepSelection, passageToMarkdown, titleFromPassage } from "./keep-selection";

const capture = (text: string): SelectionCapture => ({
  tabId: "t1",
  text,
  truncated: false,
  source: { url: "https://example.com/p", title: "Page", capturedAt: 10 },
});

describe("keepSelection", () => {
  beforeEach(() => {
    vi.mocked(workspace).mockReturnValue({
      id: "w1",
      name: "Project",
      path: null,
      trusted: false,
      createdAt: 1,
      lastOpenedAt: 1,
    });
    vi.mocked(call).mockReset();
  });

  it("quotes multiline Unicode passages and titles them from the first words", async () => {
    const text = "Hello 👋\r\n漢字とかな\r\ncafe\u0301 line";
    expect(passageToMarkdown(text)).toBe("> Hello 👋\n> 漢字とかな\n> cafe\u0301 line");
    expect(titleFromPassage(text)).toBe("Hello 👋 漢字とかな cafe\u0301 line");

    const created: Note = {
      id: "n1",
      workspaceId: "w1",
      title: titleFromPassage(text),
      body: passageToMarkdown(text),
      source: capture(text).source,
      createdAt: 1,
      updatedAt: 1,
    };
    vi.mocked(call).mockResolvedValue(created);

    await expect(keepSelection(capture(text))).resolves.toEqual(created);
    expect(call).toHaveBeenCalledWith("note_create", {
      workspaceId: "w1",
      title: titleFromPassage(text),
      body: "> Hello 👋\n> 漢字とかな\n> cafe\u0301 line",
      source: capture(text).source,
    });
  });

  it("quotes empty lines in a passage", () => {
    expect(passageToMarkdown("one\n\ntwo")).toBe("> one\n>\n> two");
  });
});

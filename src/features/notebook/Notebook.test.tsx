// @vitest-environment jsdom
import { render } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "../../lib/contracts";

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

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("./MarkdownEditor", () => ({
  MarkdownEditor: (props: { value: string; onChange: (value: string) => void; label: string }) => (
    <textarea
      aria-label={props.label}
      value={props.value}
      onInput={(event) => props.onChange(event.currentTarget.value)}
    />
  ),
}));

import { call } from "../../lib/ipc";
import { Notebook } from "./Notebook";

const note = (partial: Partial<Note> = {}): Note => ({
  id: "n1",
  workspaceId: "w1",
  title: "Kept passage",
  body: "> Hello",
  source: { url: "https://example.com/a", title: "Example", capturedAt: 1 },
  createdAt: 1,
  updatedAt: 1,
  ...partial,
});

describe("Notebook", () => {
  beforeEach(() => {
    vi.mocked(call).mockReset();
  });

  it("tells the user what to do when there are no notes", async () => {
    vi.mocked(call).mockResolvedValue([]);
    const view = render(() => <Notebook workspaceId="w1" onOpenUrl={() => {}} />);
    expect(await view.findByText(/Keep in Notebook/)).toBeTruthy();
  });

  it("opens a source link through onOpenUrl and can undo a delete", async () => {
    const notes = [note()];
    vi.mocked(call).mockImplementation(async (command) => {
      if (command === "note_list" || command === "note_search") return notes;
      if (command === "note_delete") return null;
      if (command === "note_restore") return notes[0] ?? null;
      if (command === "note_update") return notes[0] ?? null;
      return notes;
    });
    const opened: string[] = [];
    const view = render(() => <Notebook workspaceId="w1" onOpenUrl={(url) => opened.push(url)} />);
    const source = await view.findByRole("button", { name: "Example" });
    source.click();
    expect(opened).toEqual(["https://example.com/a"]);

    await view.getByRole("button", { name: "Delete note" }).click();
    expect(await view.findByRole("button", { name: "Undo" })).toBeTruthy();
    await view.getByRole("button", { name: "Undo" }).click();
    expect(call).toHaveBeenCalledWith("note_restore", { workspaceId: "w1", id: "n1" });
  });
});

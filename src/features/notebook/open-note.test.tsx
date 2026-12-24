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
  title: "Newest note",
  body: "first",
  source: null,
  createdAt: 2,
  updatedAt: 2,
  ...partial,
});

describe("Notebook resume", () => {
  beforeEach(() => {
    vi.mocked(call).mockReset();
  });

  it("reopens the note saved in the session", async () => {
    const notes = [
      note(),
      note({ id: "n2", title: "Kept passage", body: "> Hello", updatedAt: 1, createdAt: 1 }),
    ];
    vi.mocked(call).mockImplementation(async (command) => {
      if (command === "note_list" || command === "note_search") return notes;
      return notes[0] ?? null;
    });

    const view = render(() => <Notebook workspaceId="w1" openNoteId="n2" onOpenUrl={() => {}} />);
    expect(await view.findByDisplayValue("Kept passage")).toBeTruthy();
    expect(view.queryByDisplayValue("Newest note")).toBeNull();
  });
});

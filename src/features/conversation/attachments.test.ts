import { describe, expect, it } from "vitest";
import type { ContextAttachment, Note } from "../../lib/contracts";
import {
  ATTACHMENT_MIME,
  noteToAttachment,
  readDroppedAttachment,
  withAttachment,
  writeAttachmentDrag,
} from "./attachments";

function dropEvent(data: Record<string, string>): DragEvent {
  return {
    dataTransfer: {
      getData: (type: string) => data[type] ?? "",
      setData: () => {},
      types: Object.keys(data),
    },
  } as unknown as DragEvent;
}

const source = { id: "abc123", url: "https://example.com", title: "Example", capturedAt: 1 };
const note: Note = {
  id: "n1",
  workspaceId: "w1",
  notebookId: "b1",
  position: 0,
  title: "Kept",
  body: "passage",
  sources: [{ ...source, excerpt: null }],
  createdAt: 1,
  updatedAt: 1,
};

describe("attachments", () => {
  it("snapshots a note for the agent context", () => {
    expect(noteToAttachment(note)).toEqual({
      kind: "note",
      id: "n1",
      title: "Kept",
      content: "passage",
      sources: note.sources,
    });
  });

  it("round-trips a valid custom drop", () => {
    const stored: Record<string, string> = {};
    const event = {
      dataTransfer: {
        setData: (type: string, value: string) => {
          stored[type] = value;
        },
        getData: (type: string) => stored[type] ?? "",
        types: [] as string[],
        effectAllowed: "none",
      },
    } as unknown as DragEvent;
    const attachment = noteToAttachment(note);
    writeAttachmentDrag(event, attachment);
    expect(readDroppedAttachment(dropEvent(stored))).toEqual(attachment);
  });

  it("ignores malformed, foreign and oversized drops", () => {
    expect(readDroppedAttachment(dropEvent({ "text/plain": "hello" }))).toBeNull();
    expect(readDroppedAttachment(dropEvent({ [ATTACHMENT_MIME]: "{not json" }))).toBeNull();
    expect(
      readDroppedAttachment(
        dropEvent({
          [ATTACHMENT_MIME]: JSON.stringify({ kind: "note", id: "n1" }),
        }),
      ),
    ).toBeNull();
    expect(
      readDroppedAttachment(
        dropEvent({
          [ATTACHMENT_MIME]: JSON.stringify({
            kind: "note",
            id: "n1",
            title: "T",
            content: "x".repeat(1_000_001),
            sources: [],
          } satisfies ContextAttachment),
        }),
      ),
    ).toBeNull();
    expect(
      readDroppedAttachment(
        dropEvent({
          [ATTACHMENT_MIME]: JSON.stringify({
            kind: "selection",
            id: "s1",
            title: "S",
            content: "text",
            sources: [],
          }),
        }),
      ),
    ).toBeNull();
  });
});

describe("withAttachment", () => {
  const item = (id: string, content = id): ContextAttachment => ({
    kind: "note",
    id,
    title: id,
    content,
    sources: [],
  });
  it("replaces an attached note with its newer text and refuses a 21st", () => {
    expect(withAttachment([item("a"), item("b")], item("a", "new")).attachments).toEqual([
      item("a", "new"),
      item("b"),
    ]);
    const full = Array.from({ length: 20 }, (_, i) => item(String(i)));
    const refused = withAttachment(full, item("x"));
    expect(refused.attachments).toHaveLength(20);
    expect(refused.problem).toMatch(/20 attachments/);
  });
});

import type { ContextAttachment, Note, NoteSource } from "../../lib/contracts";
import {
  charCount,
  MAX_ATTACHMENT_CHARS,
  MAX_ATTACHMENTS,
  MAX_DROP_BYTES,
  MAX_SOURCE_TITLE_CHARS,
  MAX_SOURCE_URL_CHARS,
  MAX_TITLE_CHARS,
} from "./limits";

export const ATTACHMENT_MIME = "application/x-nagi-context-attachment";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && charCount(value) <= max;
}

function parseSource(value: unknown): NoteSource | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (!isBoundedString(value.url, MAX_SOURCE_URL_CHARS)) return undefined;
  if (!isBoundedString(value.title, MAX_SOURCE_TITLE_CHARS)) return undefined;
  if (typeof value.capturedAt !== "number" || !Number.isFinite(value.capturedAt)) return undefined;
  return { url: value.url, title: value.title, capturedAt: value.capturedAt };
}

function parseAttachment(value: unknown): ContextAttachment | null {
  if (!isRecord(value)) return null;
  if (!isBoundedString(value.id, 80) || value.id.length === 0) return null;
  if (!isBoundedString(value.title, MAX_TITLE_CHARS)) return null;
  if (!isBoundedString(value.content, MAX_ATTACHMENT_CHARS)) return null;

  if (value.kind === "note") {
    const source = parseSource(value.source);
    if (source === undefined) return null;
    return {
      kind: "note",
      id: value.id,
      title: value.title,
      content: value.content,
      source,
    };
  }
  if (value.kind === "file") {
    if (!isBoundedString(value.path, 1_024) || value.path.length === 0) return null;
    return {
      kind: "file",
      id: value.id,
      title: value.title,
      path: value.path,
      content: value.content,
    };
  }
  if (value.kind === "selection") {
    const source = parseSource(value.source);
    if (!source) return null;
    return {
      kind: "selection",
      id: value.id,
      title: value.title,
      content: value.content,
      source,
    };
  }
  return null;
}

export function noteToAttachment(note: Note): ContextAttachment {
  return {
    kind: "note",
    id: note.id,
    title: note.title.trim() || "Untitled",
    content: note.body,
    source: note.source,
  };
}

export function writeAttachmentDrag(event: DragEvent, attachment: ContextAttachment): void {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  transfer.setData(ATTACHMENT_MIME, JSON.stringify(attachment));
  transfer.setData("text/plain", attachment.title);
  transfer.effectAllowed = "copy";
}

export function hasAttachmentDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes(ATTACHMENT_MIME);
}

/** Reads a dropped attachment. Anything malformed, oversized or foreign is ignored. */
export function readDroppedAttachment(event: DragEvent): ContextAttachment | null {
  const transfer = event.dataTransfer;
  if (!transfer) return null;
  const raw = transfer.getData(ATTACHMENT_MIME);
  if (!raw || raw.length > MAX_DROP_BYTES) return null;
  try {
    return parseAttachment(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** Adds an attachment once. Says why when there is no room for it. */
export function withAttachment(
  all: readonly ContextAttachment[],
  next: ContextAttachment,
): { attachments: ContextAttachment[]; problem?: string } {
  const key = attachmentKey(next);
  // Attaching again brings in the newer text.
  const at = all.findIndex((item) => attachmentKey(item) === key);
  if (at >= 0) return { attachments: all.map((item, i) => (i === at ? next : item)) };
  if (all.length >= MAX_ATTACHMENTS) {
    return {
      attachments: [...all],
      problem: `A request can carry ${MAX_ATTACHMENTS} attachments. Remove one first.`,
    };
  }
  return { attachments: [...all, next] };
}

export function attachmentKey(attachment: ContextAttachment): string {
  return `${attachment.kind}:${attachment.id}`;
}

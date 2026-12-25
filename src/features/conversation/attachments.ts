import type { ContextAttachment, Note, PageSource } from "../../lib/contracts";
import {
  charCount,
  MAX_ATTACHMENT_CHARS,
  MAX_ATTACHMENTS,
  MAX_DROP_BYTES,
  MAX_SOURCE_TITLE_CHARS,
  MAX_SOURCE_URL_CHARS,
  MAX_TITLE_CHARS,
} from "../notebook/limits";
import { contextKey } from "./turn";

export const ATTACHMENT_MIME = "application/x-nagi-context-attachment";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && charCount(value) <= max;
}

function parseSources(value: unknown): PageSource[] | null {
  if (!Array.isArray(value) || value.length > 200) return null;
  const sources: PageSource[] = [];
  for (const s of value) {
    if (!isRecord(s)) return null;
    if (typeof s.id !== "string" || !/^[a-z0-9]{6,12}$/.test(s.id)) return null;
    if (!isBoundedString(s.url, MAX_SOURCE_URL_CHARS)) return null;
    if (!isBoundedString(s.title, MAX_SOURCE_TITLE_CHARS)) return null;
    if (typeof s.capturedAt !== "number" || !Number.isFinite(s.capturedAt)) return null;
    const excerpt = s.excerpt ?? null;
    if (excerpt !== null && !isBoundedString(excerpt, 2_000)) return null;
    sources.push({ id: s.id, url: s.url, title: s.title, capturedAt: s.capturedAt, excerpt });
  }
  return sources;
}

/** Notes are the only thing that can be dragged. */
function parseAttachment(value: unknown): ContextAttachment | null {
  if (!isRecord(value) || value.kind !== "note") return null;
  if (!isBoundedString(value.id, 80) || value.id.length === 0) return null;
  if (!isBoundedString(value.title, MAX_TITLE_CHARS)) return null;
  if (!isBoundedString(value.content, MAX_ATTACHMENT_CHARS)) return null;
  const sources = parseSources(value.sources);
  if (!sources) return null;
  const { id, title, content } = value as { id: string; title: string; content: string };
  return { kind: "note", id, title, content, sources };
}

export function noteToAttachment(note: Note): ContextAttachment {
  return {
    kind: "note",
    id: note.id,
    title: note.title.trim() || "Untitled",
    content: note.body,
    sources: note.sources,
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
  const key = contextKey(next);
  // Attaching again brings in the newer text.
  const at = all.findIndex((item) => contextKey(item) === key);
  if (at >= 0) return { attachments: all.map((item, i) => (i === at ? next : item)) };
  if (all.length >= MAX_ATTACHMENTS) {
    return {
      attachments: [...all],
      problem: `A request can carry ${MAX_ATTACHMENTS} attachments. Remove one first.`,
    };
  }
  return { attachments: [...all, next] };
}

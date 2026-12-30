import type { ContextAttachment, Note, Notebook, PageSource } from "../../lib/contracts";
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
export const NOTEBOOK_DRAG_MIME = "application/x-nagi-notebook";
export const SOURCE_DRAG_MIME = "application/x-nagi-research-source";

export interface DroppedNotebookRef {
  workspaceId: string;
  notebookId: string;
  title: string;
}

export interface DroppedSourceRef {
  workspaceId: string;
  sourceId: string;
  title: string;
}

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

/** Bundles a notebook's pages into one bounded attachment so the person can inspect it before sending. */
export function notebookToAttachment(
  book: Pick<Notebook, "id" | "title">,
  pages: readonly Note[],
): { attachment: ContextAttachment; omitted: number } {
  const title = book.title.trim() || "Untitled";
  const parts: string[] = [];
  const sources: PageSource[] = [];
  const seen = new Set<string>();
  let used = 0;
  let omitted = 0;
  const ceiling = MAX_ATTACHMENT_CHARS - 240;

  for (const page of pages) {
    const heading = `## ${page.title.trim() || "Untitled"}`;
    const body = page.body.trim();
    const section = body ? `${heading}\n\n${body}` : heading;
    if (used + section.length + 2 > ceiling) {
      omitted += 1;
      continue;
    }
    parts.push(section);
    used += section.length + 2;
    for (const s of page.sources) {
      if (seen.has(s.id) || sources.length >= 200) continue;
      seen.add(s.id);
      sources.push(s);
    }
  }
  if (omitted > 0) {
    parts.push(
      `(${omitted} ${omitted === 1 ? "page was" : "pages were"} left out to stay within the attachment limit.)`,
    );
  }
  return {
    attachment: {
      kind: "note",
      id: `notebook:${book.id}`,
      title: `Notebook: ${title}`,
      content: parts.join("\n\n") || "(This notebook has no pages yet.)",
      sources,
    },
    omitted,
  };
}

export function writeAttachmentDrag(event: DragEvent, attachment: ContextAttachment): void {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  transfer.setData(ATTACHMENT_MIME, JSON.stringify(attachment));
  transfer.setData("text/plain", attachment.title);
  transfer.effectAllowed = "copy";
}

export function writeNotebookDrag(
  event: DragEvent,
  book: Pick<Notebook, "id" | "workspaceId" | "title">,
): void {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  const title = book.title.trim() || "Untitled";
  const payload: DroppedNotebookRef = { workspaceId: book.workspaceId, notebookId: book.id, title };
  transfer.setData(NOTEBOOK_DRAG_MIME, JSON.stringify(payload));
  transfer.setData("text/plain", title);
  transfer.effectAllowed = "copyMove";
}

export function writeSourceDrag(event: DragEvent, ref: DroppedSourceRef): void {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  transfer.setData(SOURCE_DRAG_MIME, JSON.stringify(ref));
  transfer.setData("text/plain", ref.title);
  transfer.effectAllowed = "copyMove";
}

export function hasAttachmentDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  const list = Array.from(types);
  return (
    list.includes(ATTACHMENT_MIME) ||
    list.includes(NOTEBOOK_DRAG_MIME) ||
    list.includes(SOURCE_DRAG_MIME)
  );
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

function readRef(event: DragEvent, mime: string, idKey: "notebookId" | "sourceId") {
  const raw = event.dataTransfer?.getData(mime);
  if (!raw || raw.length > 4_096) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;
    if (!isBoundedString(parsed.workspaceId, 80) || !parsed.workspaceId) return null;
    if (!isBoundedString(parsed[idKey], 80) || !parsed[idKey]) return null;
    if (!isBoundedString(parsed.title, MAX_TITLE_CHARS)) return null;
    return parsed as Record<string, string>;
  } catch {
    return null;
  }
}

export function readDroppedNotebook(event: DragEvent): DroppedNotebookRef | null {
  const ref = readRef(event, NOTEBOOK_DRAG_MIME, "notebookId");
  return ref
    ? {
        workspaceId: ref.workspaceId as string,
        notebookId: ref.notebookId as string,
        title: ref.title as string,
      }
    : null;
}

export function readDroppedSource(event: DragEvent): DroppedSourceRef | null {
  const ref = readRef(event, SOURCE_DRAG_MIME, "sourceId");
  return ref
    ? {
        workspaceId: ref.workspaceId as string,
        sourceId: ref.sourceId as string,
        title: ref.title as string,
      }
    : null;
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

/**
 * What a research wrote, back in the conversation it was asked for in: its answer is read
 * there, and the next question or build there knows it like anything else that was said.
 */
import { createStore, reconcile } from "solid-js/store";
import type { Handoff } from "../../lib/commands/handoffs";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { noteToAttachment } from "../conversation/attachments";
import { replyText } from "../conversation/turn";
import { isReport } from "./plan";
import { from } from "./state";

interface Written {
  /** The page in its notebook, as the person left it. */
  note: ContextAttachment;
  /** The reply it was made of, down to the answer it begins with. Null when that is gone. */
  answer: AgentRun | null;
  /** There is more to read in Research. */
  more: boolean;
}
const [written, setWritten] = createStore<Record<string, Written>>({});
export const writtenIn = (h: Handoff): Written | undefined =>
  h.state === "done" ? written[h.id] : undefined;

/** The pages that researches from this conversation wrote, oldest first. */
export const writtenFor = (threadId: string | undefined): ContextAttachment[] =>
  from(threadId).flatMap((h) => writtenIn(h)?.note ?? []);
/** Whose words such a page is made of. */
export const writerOf = (threadId: string | undefined, noteId: string): string | undefined =>
  from(threadId).find((h) => h.detail.noteId === noteId)?.detail.who.provider;

/** A research begins with its judgement. What comes under the first heading makes the case. */
const LONGEST = 1_200;
export function beginning(text: string): string {
  const parts = text.trim().split(/\n{2,}/);
  const kept: string[] = [];
  let room = LONGEST;
  for (const part of parts) {
    const heading = /^#{1,6}\s/.test(part);
    if (heading && kept.length === 0) continue;
    if (heading || (kept.length > 0 && part.length > room)) break;
    kept.push(part);
    room -= part.length;
  }
  return kept.join("\n\n");
}

/** Reads it once the research is done, and again when the conversation is opened again. */
export async function loadWritten(h: Handoff): Promise<void> {
  const { id, workspaceId, threadId, detail } = h;
  if (h.kind !== "research" || h.state !== "done" || !detail.noteId) return;
  const { noteId } = detail;
  const [notes, talk] = await Promise.all([
    call("note_list", { workspaceId, notebookId: null }),
    threadId ? call("thread_open", { workspaceId, threadId }).catch(() => null) : null,
  ]);
  const note = notes.find((n) => n.id === noteId);
  // The person threw it away, so it does not come back here either.
  if (!note) return setWritten(id, undefined as never);
  // Several rounds of one research share its conversation. Its own ended before it did.
  const run = talk?.runs.findLast(
    (r) => isReport(r.text) && r.state === "done" && r.queuedAt <= (detail.endedAt ?? Infinity),
  );
  const whole = run ? replyText(run) : "";
  const text = beginning(whole);
  setWritten(
    id,
    reconcile({
      note: noteToAttachment(note),
      answer: run && text ? { ...run, transcript: [{ kind: "text", text }], approvals: [] } : null,
      more: text.length < whole.trim().length,
    }),
  );
}

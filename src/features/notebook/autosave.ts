import type { PageSource } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_MS } from "./limits";

/** "failed" is tried again by itself. "refused" is not, until the page changes. */
export type AutosaveStatus = "idle" | "saving" | "saved" | "failed" | "refused";

/** The answer to the same text would be no every time: it is too long, or the page is gone. */
const isRefusal = (cause: unknown) =>
  cause instanceof AppError && (cause.code === "invalid" || cause.code === "not_found");

export interface NoteDraft {
  id: string;
  /** The project the page belongs to, so a late retry still saves to it. */
  workspaceId: string;
  title: string;
  body: string;
  /** Sources the text started to cite and that are not saved yet. */
  addSources: PageSource[];
}

interface Buffer extends Omit<NoteDraft, "addSources"> {
  /** Every source added here. Those already sent stay, because a list may be older than them. */
  added: PageSource[];
  sent: Set<string>;
  generation: number;
  dirty: boolean;
  /** What the last save came to, when it did not work. */
  problem: "failed" | "refused" | null;
  /** Deleted pages are not saved, but their text is kept in case they come back. */
  held: boolean;
}

export interface NoteAutosave {
  /** Takes the newest text of any page, open or not. */
  change(draft: Omit<NoteDraft, "addSources">, addSources?: PageSource[]): void;
  /** The newest text and every source added to it, when this session has changed the page. */
  latest(id: string): NoteDraft | null;
  /** True when nothing typed in this page is waiting to be saved. */
  isSaved(id: string): boolean;
  /** Pages with text that is not saved, in every project. Deleted pages are left out. */
  unsaved(): NoteDraft[];
  /** Saves one page now, or all of them. Failures are retried, never thrown. */
  flush(id?: string): Promise<void>;
  /** Forgets the text of pages that is saved, because it may have changed somewhere else since. */
  forget(): void;
  hold(id: string): void;
  release(id: string): void;
  /** Leaves out a source that was removed before it was saved. */
  dropSource(id: string, sourceId: string): void;
}

export function createNoteAutosave(options: {
  delayMs?: number;
  retryMs?: number;
  save: (draft: NoteDraft) => Promise<unknown>;
  /** `cause` says why a save did not work. */
  onStatus?: (id: string, status: AutosaveStatus, cause?: unknown) => void;
}): NoteAutosave {
  const delayMs = options.delayMs ?? AUTOSAVE_DELAY_MS;
  const retryMs = options.retryMs ?? AUTOSAVE_RETRY_MS;
  const buffers = new Map<string, Buffer>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let writing: Promise<void> = Promise.resolve();

  const draftOf = ({ id, workspaceId, title, body, added, sent }: Buffer): NoteDraft => ({
    id,
    workspaceId,
    title,
    body,
    addSources: added.filter((s) => !sent.has(s.id)),
  });
  /** What was refused may be fine now. */
  const reconsider = (buffer: Buffer) => {
    if (buffer.problem === "refused") buffer.problem = "failed";
  };
  const waiting = (b: Buffer | undefined): b is Buffer => !!b?.dirty && !b.held;

  function schedule(id: string, delay: number): void {
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => void persist(id), delay),
    );
  }

  /** Writes go one at a time, so an older text can never land after a newer one. */
  function persist(id: string): Promise<void> {
    clearTimeout(timers.get(id));
    writing = writing.then(async () => {
      const buffer = buffers.get(id);
      if (!waiting(buffer) || buffer.problem === "refused") return;
      const { generation } = buffer;
      const draft = draftOf(buffer);
      // A problem stays on screen until it is solved, instead of coming and going with each try.
      if (!buffer.problem) options.onStatus?.(id, "saving");
      try {
        await options.save(draft);
        for (const s of draft.addSources) buffer.sent.add(s.id);
        buffer.problem = null;
        if (buffer.generation === generation) {
          buffer.dirty = false;
          options.onStatus?.(id, "saved");
        } else schedule(id, delayMs);
      } catch (cause) {
        const changed = buffer.generation !== generation;
        const refused = isRefusal(cause) && !changed;
        buffer.problem = refused ? "refused" : "failed";
        options.onStatus?.(id, buffer.problem, cause);
        if (!refused) schedule(id, changed ? delayMs : retryMs);
      }
    });
    return writing;
  }

  return {
    change({ id, workspaceId, title, body }, addSources = []) {
      const buffer: Buffer = buffers.get(id) ?? {
        id,
        workspaceId,
        title,
        body,
        added: [],
        sent: new Set(),
        generation: 0,
        dirty: false,
        problem: null,
        held: false,
      };
      const known = new Set(buffer.added.map((s) => s.id));
      const added = addSources.filter((s) => !known.has(s.id));
      reconsider(buffer);
      // The same object stays in use, because a save may be holding on to it.
      buffers.set(
        id,
        Object.assign(buffer, {
          workspaceId,
          title,
          body,
          added: [...buffer.added, ...added],
          generation: buffer.generation + 1,
          dirty: true,
        }),
      );
      schedule(id, delayMs);
    },
    latest(id) {
      const buffer = buffers.get(id);
      return buffer ? { ...draftOf(buffer), addSources: [...buffer.added] } : null;
    },
    isSaved: (id) => !buffers.get(id)?.dirty,
    unsaved: () => [...buffers.values()].filter(waiting).map(draftOf),
    async flush(id) {
      const ids = id ? [id] : [...buffers.values()].filter(waiting).map((b) => b.id);
      await Promise.all(ids.map(persist));
    },
    forget() {
      for (const [id, buffer] of buffers) if (!buffer.dirty && !buffer.held) buffers.delete(id);
    },
    hold(id) {
      const buffer = buffers.get(id);
      if (buffer) buffer.held = true;
    },
    release(id) {
      const buffer = buffers.get(id);
      if (!buffer) return;
      buffer.held = false;
      reconsider(buffer);
      if (buffer.dirty) schedule(id, 0);
    },
    dropSource(id, sourceId) {
      const buffer = buffers.get(id);
      if (!buffer) return;
      buffer.added = buffer.added.filter((s) => s.id !== sourceId);
      buffer.sent.delete(sourceId);
      reconsider(buffer);
      if (buffer.dirty) schedule(id, delayMs);
    },
  };
}

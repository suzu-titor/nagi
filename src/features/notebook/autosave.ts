import type { PageSource } from "../../lib/contracts";
import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_MS } from "./limits";

export type AutosaveStatus = "idle" | "saving" | "saved" | "failed";

export interface NoteDraft {
  id: string;
  /** The project the page belongs to, so a late retry still saves to it. */
  workspaceId: string;
  title: string;
  body: string;
  /** Sources the text started to cite and that are not saved yet. */
  addSources: PageSource[];
}

interface Buffer extends NoteDraft {
  generation: number;
  dirty: boolean;
  /** Deleted pages are not saved, but their text is kept in case they come back. */
  held: boolean;
}

export interface NoteAutosave {
  /** Takes the newest text of any page, open or not. */
  change(draft: Omit<NoteDraft, "addSources">, addSources?: PageSource[]): void;
  /** The newest text, when this session has changed the page. Newer than any list. */
  latest(id: string): NoteDraft | null;
  /** True when nothing typed in this page is waiting to be saved. */
  isSaved(id: string): boolean;
  /** Pages with text that is not saved, in every project. Deleted pages are left out. */
  unsaved(): NoteDraft[];
  /** Saves one page now, or all of them. Failures are retried, never thrown. */
  flush(id?: string): Promise<void>;
  hold(id: string): void;
  release(id: string): void;
  /** Leaves out a source that was removed before it was saved. */
  dropSource(id: string, sourceId: string): void;
}

export function createNoteAutosave(options: {
  delayMs?: number;
  retryMs?: number;
  save: (draft: NoteDraft) => Promise<unknown>;
  onStatus?: (id: string, status: AutosaveStatus) => void;
}): NoteAutosave {
  const delayMs = options.delayMs ?? AUTOSAVE_DELAY_MS;
  const retryMs = options.retryMs ?? AUTOSAVE_RETRY_MS;
  const buffers = new Map<string, Buffer>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let writing: Promise<void> = Promise.resolve();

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
      if (!waiting(buffer)) return;
      const { workspaceId, title, body, generation } = buffer;
      const addSources = [...buffer.addSources];
      options.onStatus?.(id, "saving");
      try {
        await options.save({ id, workspaceId, title, body, addSources });
        const sent = new Set(addSources.map((s) => s.id));
        buffer.addSources = buffer.addSources.filter((s) => !sent.has(s.id));
        if (buffer.generation === generation) {
          buffer.dirty = false;
          options.onStatus?.(id, "saved");
        } else schedule(id, delayMs);
      } catch {
        options.onStatus?.(id, "failed");
        schedule(id, retryMs);
      }
    });
    return writing;
  }

  const draftOf = ({ id, workspaceId, title, body, addSources }: Buffer): NoteDraft => ({
    id,
    workspaceId,
    title,
    body,
    addSources: [...addSources],
  });

  return {
    change({ id, workspaceId, title, body }, addSources = []) {
      const buffer = buffers.get(id) ?? { id, addSources: [], generation: 0, held: false };
      const known = new Set(buffer.addSources.map((s) => s.id));
      const added = addSources.filter((s) => !known.has(s.id));
      // The same object stays in use, because a save may be holding on to it.
      buffers.set(
        id,
        Object.assign(buffer, {
          workspaceId,
          title,
          body,
          addSources: [...buffer.addSources, ...added],
          generation: buffer.generation + 1,
          dirty: true,
        }),
      );
      schedule(id, delayMs);
    },
    latest(id) {
      const buffer = buffers.get(id);
      return buffer ? draftOf(buffer) : null;
    },
    isSaved: (id) => !buffers.get(id)?.dirty,
    unsaved: () => [...buffers.values()].filter(waiting).map(draftOf),
    async flush(id) {
      const ids = id ? [id] : [...buffers.values()].filter(waiting).map((b) => b.id);
      await Promise.all(ids.map(persist));
    },
    hold(id) {
      const buffer = buffers.get(id);
      if (buffer) buffer.held = true;
    },
    release(id) {
      const buffer = buffers.get(id);
      if (!buffer) return;
      buffer.held = false;
      if (buffer.dirty) schedule(id, 0);
    },
    dropSource(id, sourceId) {
      const buffer = buffers.get(id);
      if (buffer) buffer.addSources = buffer.addSources.filter((s) => s.id !== sourceId);
    },
  };
}

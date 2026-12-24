import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_MS } from "./limits";

export type AutosaveStatus =
  { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

export interface NoteDraft {
  id: string;
  /** The project the note belongs to, so a late retry still saves to it. */
  workspaceId: string;
  title: string;
  body: string;
}

interface Buffer extends NoteDraft {
  generation: number;
  dirty: boolean;
}

export interface NoteAutosave {
  load(draft: NoteDraft | null): Promise<void>;
  change(patch: Partial<Pick<NoteDraft, "title" | "body">>): void;
  current(): NoteDraft | null;
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

export function createNoteAutosave(options: {
  delayMs?: number;
  retryMs?: number;
  save: (draft: NoteDraft) => Promise<unknown>;
  onStatus?: (status: AutosaveStatus) => void;
  onError?: (message: string) => void;
}): NoteAutosave {
  const delayMs = options.delayMs ?? AUTOSAVE_DELAY_MS;
  const retryMs = options.retryMs ?? AUTOSAVE_RETRY_MS;
  const buffers = new Map<string, Buffer>();
  let currentId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  let disposed = false;

  function status(next: AutosaveStatus): void {
    options.onStatus?.(next);
  }

  function currentBuffer(): Buffer | null {
    return currentId ? (buffers.get(currentId) ?? null) : null;
  }

  function schedule(id: string): void {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void persist(id);
    }, delayMs);
  }

  function scheduleRetry(): void {
    if (disposed) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      for (const buffer of buffers.values()) if (buffer.dirty) void persist(buffer.id);
    }, retryMs);
  }

  async function persist(id: string): Promise<void> {
    const buffer = buffers.get(id);
    if (!buffer?.dirty) return;
    const { workspaceId, title, body } = buffer;
    const snapshot: NoteDraft = { id, workspaceId, title, body };
    const generation = buffer.generation;
    if (currentId === id) status({ kind: "saving" });
    writing = writing
      .catch(() => {})
      .then(async () => {
        try {
          await options.save(snapshot);
          const latest = buffers.get(id);
          if (latest && latest.generation === generation) {
            latest.dirty = false;
            if (currentId === id) status({ kind: "saved" });
          } else if (latest?.dirty) {
            schedule(id);
          }
        } catch (cause) {
          const message =
            cause instanceof Error ? cause.message : "This note could not be saved. Retrying.";
          const latest = buffers.get(id);
          if (latest) latest.dirty = true;
          if (currentId === id) {
            status({
              kind: "error",
              message:
                "This note could not be saved. Your text is still here, and Nagi will retry.",
            });
          }
          options.onError?.(message);
          scheduleRetry();
        }
      });
    await writing;
  }

  async function flushId(id: string | null): Promise<void> {
    if (!id) return;
    clearTimeout(timer);
    const buffer = buffers.get(id);
    if (buffer?.dirty) await persist(id);
    else await writing.catch(() => {});
  }

  return {
    async load(draft) {
      const previous = currentId;
      if (previous && previous !== draft?.id) await flushId(previous);
      if (!draft) {
        currentId = null;
        status({ kind: "idle" });
        return;
      }
      currentId = draft.id;
      // Only this editor changes notes, so text it already holds is newer than
      // any list or search result that arrives later.
      if (buffers.has(draft.id)) {
        if (buffers.get(draft.id)?.dirty) return;
      } else {
        buffers.set(draft.id, { ...draft, generation: 0, dirty: false });
      }
      status({ kind: "idle" });
    },
    change(patch) {
      const buffer = currentBuffer();
      if (!buffer) return;
      if (patch.title !== undefined) buffer.title = patch.title;
      if (patch.body !== undefined) buffer.body = patch.body;
      buffer.dirty = true;
      buffer.generation += 1;
      status({ kind: "idle" });
      schedule(buffer.id);
    },
    current() {
      const buffer = currentBuffer();
      if (!buffer) return null;
      const { id, workspaceId, title, body } = buffer;
      return { id, workspaceId, title, body };
    },
    async flush() {
      await flushId(currentId);
      const pending = [...buffers.values()].filter((buffer) => buffer.dirty);
      for (const buffer of pending) await persist(buffer.id);
    },
    async dispose() {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      const pending = [...buffers.values()].filter((buffer) => buffer.dirty);
      for (const buffer of pending) await persist(buffer.id);
      await writing.catch(() => {});
    },
  };
}

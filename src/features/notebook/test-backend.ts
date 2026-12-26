/** A small stand-in for the native side, for tests only. */
import { cleanup, configure } from "@solidjs/testing-library";
import { afterEach, vi } from "vitest";
import type { AgentRun, Note, Notebook, PageSource, Workspace } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";

export const project = (id: string): Workspace => ({
  id,
  name: id,
  path: null,
  trusted: false,
  createdAt: 1,
  lastOpenedAt: 1,
});
export const source = (id: string, excerpt: string | null = `Passage ${id}`): PageSource => ({
  id,
  url: `https://example.com/${id}`,
  title: `Page ${id}`,
  capturedAt: 1,
  excerpt,
});
export const notebook = (id: string, workspaceId = "w1", title = id): Notebook => ({
  id,
  workspaceId,
  title,
  color: "blue",
  symbol: "wave",
  texture: "cloth",
  picture: null,
  pages: 0,
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
});
export const page = (id: string, body: string, patch: Partial<Note> = {}): Note => ({
  id,
  workspaceId: "w1",
  notebookId: "b1",
  title: id,
  body,
  sources: [],
  position: 0,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

export function backend(books: Notebook[], notes: Note[]) {
  const runs: AgentRun[] = [];
  const deleted = new Set<string>();
  const failing = new Set<string>();
  const refusing = new Map<string, AppError>();
  const holds = new Map<string, { when: "before" | "after"; until: Promise<void> }>();
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let serial = 0;
  let threads = 0;
  const threadOf = (run: AgentRun) => run.threadId ?? "t1";
  const theNote = (id: unknown) => {
    const found = notes.find((n) => n.id === id);
    if (!found) throw new AppError("not_found", "That page no longer exists.");
    return found;
  };
  const inBook = (id: unknown) => notes.filter((n) => n.notebookId === id && !deleted.has(n.id));
  // biome-ignore lint/suspicious/noExplicitAny: each command has its own arguments
  const commands: Record<string, (a: any) => unknown> = {
    notebook_list: (a) =>
      books.filter((b) => b.workspaceId === a.workspaceId && !deleted.has(b.id)),
    notebook_delete: (a) => void deleted.add(a.id),
    notebook_restore: (a) => {
      deleted.delete(a.id);
      return books.find((b) => b.id === a.id);
    },
    notebook_create: (a) => {
      serial += 1;
      const made = { ...notebook(`made-${serial}`, a.workspaceId, a.title), ...a };
      books.push(made);
      return made;
    },
    note_list: (a) =>
      a.notebookId
        ? inBook(a.notebookId)
        : notes.filter((n) => n.workspaceId === a.workspaceId && !deleted.has(n.id)),
    note_create: (a) => {
      serial += 1;
      const { workspaceId, title, sources } = a;
      const made = page(`new-${serial}`, a.body, {
        workspaceId,
        title,
        sources,
        notebookId: a.notebookId ?? "b1",
      });
      notes.push(made);
      return made;
    },
    note_update: (a) => {
      const note = theNote(a.id);
      if (note.workspaceId !== a.workspaceId) throw new AppError("not_found", "Wrong project.");
      const { title, body } = a;
      return Object.assign(note, { title, body, sources: [...note.sources, ...a.addSources] });
    },
    note_remove_source: (a) => {
      const note = theNote(a.id);
      note.sources = note.sources.filter((s) => s.id !== a.sourceId);
      return note;
    },
    note_move: (a) => {
      const note = theNote(a.id);
      notes.splice(notes.indexOf(note), 1);
      note.notebookId = a.notebookId;
      const after = inBook(a.notebookId)[a.position ?? 1e6];
      notes.splice(after ? notes.indexOf(after) : notes.length, 0, note);
      return note;
    },
    note_delete: (a) => void deleted.add(a.id),
    note_restore: (a) => {
      deleted.delete(a.id);
      return theNote(a.id);
    },
    agent_providers: () => [
      {
        id: "claude",
        name: "Claude Code",
        available: true,
        version: "1",
        reason: null,
        readingReason: null,
        helpersReason: null,
        models: [],
      },
    ],
    thread_list: (a) =>
      [...new Set(runs.map(threadOf))].map((id) => ({
        id,
        workspaceId: a.workspaceId,
        title: id,
        parentThreadId: null,
        state: runs.findLast((r) => threadOf(r) === id)?.state ?? null,
      })),
    thread_create: (a) => {
      threads += 1;
      return {
        ...{
          id: `t${threads}`,
          workspaceId: a.workspaceId,
          parentThreadId: null,
          origin: a.origin,
        },
      };
    },
    thread_open: (a) => ({
      thread: { id: a.threadId, workspaceId: a.workspaceId, parentThreadId: null, origin: null },
      draft: { text: "", attachments: [], mode: "ask", provider: null, model: null, left: [] },
      runs: runs.filter((r) => threadOf(r) === a.threadId),
      helpers: [],
      broughtFrom: null,
      copiedFrom: null,
    }),
    ask_start: (a) => {
      serial += 1;
      const run = { id: `run-${serial}`, workspaceId: "w1", mode: "ask", state: "running" };
      const fresh = { message: null, transcript: [], approvals: [], seq: 0, review: "none" };
      runs.push({ ...a, ...run, ...fresh, acceptedPaths: [], startedAt: 1, endedAt: null });
      return run.id;
    },
    run_set_outcome: (a) => {
      const target = runs.find((r) => r.id === a.runId)?.target;
      if (target) target.outcome = a.outcome;
      return null;
    },
    browser_reveal: () => ({ status: "changed", tabId: null }),
  };
  return {
    notes,
    books,
    runs,
    calls,
    /** Commands that fail for now. */
    failing,
    /** Commands that are refused, and what is said about it. */
    refusing,
    /** Keeps a command waiting, before it does anything or with its answer ready. Returns the end of it. */
    hold: (command: string, when: "before" | "after" = "before") => {
      let end = () => {};
      const until = new Promise<void>((done) => {
        end = done;
      });
      holds.set(command, { when, until });
      return () => {
        holds.delete(command);
        end();
      };
    },
    note: theNote,
    called: (command: string) => calls.filter((c) => c.command === command).map((c) => c.args),
    call: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args: structuredClone(args) });
      const held = holds.get(command);
      if (held?.when === "before") await held.until;
      if (failing.has(command)) throw new AppError("database", "The disk is full.");
      const refused = refusing.get(command);
      if (refused) throw refused;
      const answer = structuredClone(commands[command]?.(args) ?? null);
      if (held?.when === "after") await held.until;
      return answer;
    },
  };
}
export type Backend = ReturnType<typeof backend>;

/** What jsdom leaves out and the editor needs, and a clean page after each test. */
export function prepareDom(): void {
  afterEach(cleanup);
  // The first test in a file also waits for the editor to load, which is slow on a busy PC.
  vi.setConfig({ testTimeout: 20_000 });
  configure({ asyncUtilTimeout: 5_000 });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const none = () => [] as unknown as DOMRectList;
  Range.prototype.getClientRects = none;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

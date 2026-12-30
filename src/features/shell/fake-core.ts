/**
 * A small core for tests that use the whole window: two projects, a few tabs
 * and conversations, all in memory. It answers the way the native one does, so
 * a sleeping tab can't be read and only a page on screen is searched for a passage.
 */

import type { Space, SpaceProject } from "../../lib/commands/spaces";
import type {
  AgentProvider,
  AgentRun,
  Events,
  Note,
  Notebook,
  Origin,
  Tab,
  TabRuntime,
  Thread,
  ThreadContent,
  ThreadDraft,
  Workspace,
} from "../../lib/contracts";
import type { Ai } from "../../lib/prefs/ai";
import { defaultSession } from "../../lib/session";

export interface Page {
  title: string;
  text: string[];
}
const project = (id: string, name: string, path: string | null): Workspace => ({
  ...{ id, name, path, trusted: path !== null, createdAt: 1, lastOpenedAt: 1 },
});
const provider = (id: AgentProvider["id"], name: string): AgentProvider => ({
  ...{ id, name, available: true, version: "1", reason: null },
  ...{ readingReason: null, helpersReason: null, asksEdits: true, efforts: [], models: [] },
});
const writing = (): ThreadDraft => ({
  ...{ text: "", attachments: [], mode: "ask", provider: null, model: null },
  ...{
    effort: null,
    helpers: true,
    helpersAtOnce: null,
    permission: null,
    left: [],
    withReading: false,
  },
});

export const harbour = project("harbour", "Harbour tides", "C:/projects/harbour");
export const lights = project("lights", "Pier lights", "C:/projects/lights");
export const browsing = project("browsing", "Browsing", null);
/** The tabs of Study, which are in no project. */
export const desk = project("desk", "Study", null);
export const bench = project("bench", "Work", null);

const look = (id: string, icon: string, tint: string) => ({
  ...{ id, icon, tint, folded: true, archivedAt: null },
});
const mode = (id: string, name: string, homeId: string, projects: SpaceProject[]): Space => ({
  ...{ id, name, icon: "book", tint: "lamp", homeId, lastId: null, projects },
  ...{ archivedAt: null, removedAt: null },
});

export const TIDES = "https://tides.example.com/predictions";
export const SILL = "https://harbour.example.com/sill";
export const NOTICE = "https://notices.example.com/today";

type Entry = Omit<ThreadContent, "helpers">;
type Args = Record<string, unknown> & { id: string; workspaceId: string; threadId: string };

/** What the list says about it. */
const summary = ({ thread, runs }: Entry) => ({
  ...{ ...thread, state: runs.at(-1)?.state ?? null, needsAnswer: false, helpersActive: 0 },
  ...{ reviewOpen: false, asks: false, activeAt: 1, pinned: false, settled: false },
  ...{ archived: false, unread: false, mode: null, provider: null, model: null },
  ...{ branch: null, helpers: 0 },
});

class Core {
  calls: { command: string; args: Args }[] = [];
  pages: Record<string, Page> = {};
  selected: Record<string, string> = {};
  /** Reading these fails with a code of the core's. */
  unreadable: Record<string, string> = {};
  ai: Partial<Ai> = {};
  tabs: Tab[] = [];
  live = new Map<string, TabRuntime>();
  /** Tabs on screen. Like the native core, only these are searched for a passage. */
  shown = new Set<string>();
  /** The page that has the keyboard, or null while Nagi's own interface has it. */
  keyboard: string | null = null;
  books: Notebook[] = [];
  spaces: Space[] = [];
  notes: Note[] = [];
  threads: Entry[] = [];
  extraWorkspaces: Workspace[] = [];
  /** Commands that fail, with what the core says. */
  refuse: Record<string, string> = {};
  /** What a command says, for those that need no more than that here. */
  answers: Record<string, unknown> = {};
  /** Holds readings back until it settles. */
  wait: Promise<void> | null = null;
  private handlers = new Map<string, Set<(payload: never) => void>>();
  private made = 0;

  reset() {
    this.calls = [];
    this.selected = {};
    this.unreadable = {};
    this.ai = {};
    this.live.clear();
    this.shown.clear();
    this.keyboard = null;
    this.books = [];
    this.extraWorkspaces = [];
    this.spaces = [
      mode("internet", "Internet", "browsing", []),
      mode("study", "Study", "desk", []),
      mode("work", "Work", "bench", [
        look("harbour", "calm", "moss"),
        look("lights", "star", "lamp"),
      ]),
    ];
    this.notes = [];
    this.threads = [];
    this.refuse = {};
    this.answers = {};
    this.wait = null;
    this.handlers.clear();
    this.pages = {
      [TIDES]: { title: "How tide predictions work", text: ["A tide is a sum of waves."] },
      [SILL]: { title: "The harbour sill", text: ["The sill dries at low water."] },
      [NOTICE]: { title: "Notices", text: ["The lock is closed on Monday."] },
    };
    this.tabs = [
      this.tab("tides", "harbour", TIDES),
      this.tab("sill", "harbour", SILL),
      this.tab("notice", "harbour", NOTICE),
      this.tab("lamp", "lights", "https://lamps.example.com/"),
      this.tab("loose", "browsing", TIDES),
    ];
  }
  tab(id: string, workspaceId: string, url: string): Tab {
    const position = this.tabs.length;
    const title = this.pages[url]?.title ?? "";
    return { id, workspaceId, url, title, position, pinned: false, scrollY: 0, lastActiveAt: 1 };
  }
  /** Loads a tab, as showing it does. */
  load(
    id: string,
    url = this.tabs.find((t) => t.id === id)?.url ?? "",
    more: Partial<TabRuntime> = {},
  ) {
    const page: TabRuntime = {
      ...{ id, url, title: this.pages[url]?.title ?? "", favicon: null, loading: false },
      ...{
        canGoBack: false,
        canGoForward: false,
        live: true,
        audible: false,
        zoom: 1,
        error: null,
      },
      ...more,
    };
    const tab = this.tabs.find((t) => t.id === id);
    if (tab) tab.url = url;
    this.live.set(id, page);
    this.emit("browser:tab", page);
  }
  emit<K extends keyof Events>(event: K, payload: Events[K]) {
    for (const run of this.handlers.get(event) ?? []) run(structuredClone(payload) as never);
  }
  on = async (event: string, run: (payload: never) => void) => {
    const all = this.handlers.get(event) ?? new Set();
    this.handlers.set(event, all.add(run));
    return () => all.delete(run);
  };
  named = (command: string) => this.calls.filter((c) => c.command === command).map((c) => c.args);

  thread(workspaceId: string, title = "New conversation", origin: Origin | null = null): Entry {
    this.made += 1;
    const thread = { id: `thread-${this.made}`, workspaceId, title } as Thread;
    Object.assign(thread, { temporary: workspaceId === "browsing", parentThreadId: null, origin });
    thread.createdAt = 1;
    const entry: Entry = {
      thread,
      draft: writing(),
      runs: [],
      broughtFrom: null,
      copiedFrom: null,
    };
    this.threads.push(entry);
    return entry;
  }
  entry(id: string): Entry {
    const found = this.threads.find((t) => t.thread.id === id);
    if (!found) throw { code: "not_found", message: "That conversation no longer exists." };
    return found;
  }
  /** Ends the latest message with this answer. */
  answer(threadId: string, text: string) {
    const run = this.entry(threadId).runs.at(-1);
    if (!run) throw new Error("Nothing was sent.");
    Object.assign(run, { state: "done", transcript: [{ kind: "text", text }], endedAt: 2 });
    const to = { runId: run.id, threadId, at: 2 };
    this.emit("agent:event", { ...to, seq: 1, kind: "text", text });
    this.emit("agent:event", {
      ...{ ...to, seq: 2, kind: "state", state: "done", message: null, review: "none" },
    } as Events["agent:event"]);
  }

  async run(command: string, args: Args): Promise<unknown> {
    this.calls.push({ command, args });
    const refused = this.refuse[command];
    if (refused) throw { code: "invalid", message: refused };
    if (command in this.answers) return this.answers[command];
    switch (command) {
      case "settings_load":
        return {
          ...{ theme: "light", greeting: "plain", shortcuts: [], pinnedSites: [], searchUrl: "" },
          ai: this.ai,
        };
      case "workspace_list":
        return [harbour, lights, browsing, desk, bench, ...this.extraWorkspaces];
      case "project_new": {
        this.made += 1;
        const name = String(args.name ?? "New project");
        const made = project(`made-${this.made}`, name, `C:/Nagi/${name}`);
        this.extraWorkspaces.push(made);
        return made;
      }
      case "space_list":
        return this.spaces;
      case "space_open":
        return { internet: browsing, study: desk }[args.id] ?? bench;
      case "window_pages":
        return [...this.live.values()];
      case "tab_places":
        return (args.workspaceIds as string[]).map((workspaceId) => ({
          workspaceId,
          tabs: this.tabs.filter((t) => t.workspaceId === workspaceId),
          groups: [],
        }));
      case "tab_move":
        for (const t of this.tabs) {
          if ((args.ids as string[]).includes(t.id)) t.workspaceId = args.workspaceId;
        }
        return null;
      case "workspace_browsing":
        return browsing;
      case "workspace_touch":
        return [harbour, lights, browsing, desk, bench, ...this.extraWorkspaces].find(
          (w) => w.id === args.id,
        );
      case "session_load": {
        const first = this.tabs.find((t) => t.workspaceId === args.workspaceId);
        return { ...defaultSession(), activeTabId: first?.id ?? null };
      }
      case "tab_list":
        return this.tabs.filter((t) => t.workspaceId === args.workspaceId);
      case "tab_create": {
        const tab = this.tab(`made-${this.tabs.length}`, args.workspaceId, args.url as string);
        this.tabs.push(tab);
        return tab;
      }
      case "tab_close":
        this.tabs = this.tabs.filter((t) => t.id !== args.id);
        this.live.delete(args.id);
        return null;
      case "tab_set_pinned": {
        const tab = this.tabs.find((t) => t.id === args.id);
        if (tab) {
          tab.pinned = Boolean(args.pinned);
          if (tab.pinned) tab.groupId = null;
        }
        return null;
      }
      case "browser_show":
        this.shown.add(args.id);
        if (!this.live.has(args.id)) queueMicrotask(() => this.load(args.id));
        return null;
      case "browser_hide":
        this.shown.delete(args.id);
        return null;
      case "browser_hide_all":
        this.shown.clear();
        return null;
      case "browser_focus":
        if (this.shown.has(args.id)) this.keyboard = args.id;
        return null;
      case "browser_focus_ui":
        this.keyboard = null;
        return null;
      case "t3_status":
      case "t3_ensure":
        return { state: "ready", message: null };
      case "t3_threads":
        return [];
      case "notebook_list":
        return this.books.filter((b) => b.workspaceId === args.workspaceId);
      case "note_create": {
        const note = {
          ...{ id: `note-${this.calls.length}`, workspaceId: args.workspaceId, notebookId: "b1" },
          ...{ title: args.title, body: args.body, sources: args.sources, position: 0 },
          ...{ createdAt: 1, updatedAt: 1 },
        } as unknown as Note;
        this.notes.push(note);
        return note;
      }
      case "note_list":
        return this.notes.filter((n) => n.workspaceId === args.workspaceId);
      case "note_cards":
        return this.notes
          .filter((n) => n.workspaceId === args.workspaceId)
          .map((n) => ({
            ...{ id: n.id, notebookId: n.notebookId, title: n.title, position: n.position },
            ...{ createdAt: 1, updatedAt: 1, tags: [], links: [], props: {}, tasks: [0, 0] },
            ...{ template: n.title.startsWith("Template"), day: null },
          }));
      case "note_daily": {
        const found = this.notes.find((n) => n.id === "today");
        const { workspaceId, title, body } = args;
        const made = { id: "today", workspaceId, notebookId: "b1", title, body, sources: [] };
        if (!found) this.notes.push({ ...made, position: 0, createdAt: 1, updatedAt: 1 } as never);
        return found ?? made;
      }
      case "browser_read":
        await this.wait;
        return this.read(args.id, args.scope as "page" | "selection");
      case "browser_reveal":
        return this.reveal(args.workspaceId, args.url as string, args.text as string);
      case "thread_list":
        return this.threads
          .filter((t) => t.thread.workspaceId === args.workspaceId)
          .map((t) => summary(t));
      case "rail_load":
        return {
          projects: [harbour, lights].map(({ id }) => ({
            ...{ workspaceId: id, branch: "main", logo: null, folded: false },
          })),
          threads: this.threads.filter((t) => !t.thread.temporary).map((t) => summary(t)),
        };
      case "thread_create":
        return this.thread(args.workspaceId, undefined, args.origin as Origin).thread;
      case "thread_open":
        return { ...this.entry(args.threadId), helpers: [] };
      case "thread_save_draft":
        this.entry(args.threadId).draft = args.draft as ThreadDraft;
        return null;
      case "thread_set_origin":
        return Object.assign(this.entry(args.threadId).thread, { origin: args.origin });
      case "thread_copy": {
        const { thread: from, runs } = this.entry(args.threadId);
        const to = args.workspaceId ?? from.workspaceId;
        const made = this.thread(to, from.title, args.origin as Origin);
        made.runs = runs.map((r) => ({ ...r, id: `${r.id}-copy`, threadId: made.thread.id }));
        made.copiedFrom = { threadId: from.id, workspaceId: from.workspaceId, title: from.title };
        return made.thread;
      }
      case "thread_move":
        return Object.assign(this.entry(args.threadId).thread, {
          ...{ workspaceId: args.workspaceId, temporary: false },
        });
      case "research_create":
        return {
          id: "research-1",
          workspaceId: args.workspaceId,
          threadId: null,
          notebookId: null,
        };
      case "agent_providers":
        return [provider("claude", "Claude Code"), provider("codex", "Codex")];
      case "ask_start":
      case "agent_start":
        return this.begin(command === "ask_start" ? "ask" : "build", args);
      case "git_status":
        return { repository: true, branch: "main", files: [] };
      default:
        return command.endsWith("_list") ? [] : null;
    }
  }
  private begin(mode: "ask" | "build", args: Args) {
    const entry = this.entry(args.threadId);
    const run = {
      ...{ id: `run-${this.calls.length}`, threadId: args.threadId, mode, target: null },
      ...{ provider: args.provider, model: null, text: args.text, context: args.context },
      ...{ workspaceId: entry.thread.workspaceId, earlier: args.earlier, state: "running" },
      ...{ message: null, transcript: [], approvals: [], seq: 0, review: "none" },
      ...{ reported: false, acceptedPaths: [], queuedAt: 2, startedAt: 2, endedAt: null },
    } as unknown as AgentRun;
    entry.runs.push(run);
    return run.id;
  }
  private read(id: string, scope: "page" | "selection") {
    const at = this.live.get(id);
    if (!at) throw { code: "unavailable", message: "Open this tab first before reading it." };
    const why = this.unreadable[at.url];
    if (why) throw { code: why, message: "From the core." };
    const chosen = this.selected[id];
    if (scope === "selection" && !chosen) return null;
    const text = scope === "page" ? (this.pages[at.url]?.text ?? []) : [chosen as string];
    if (text.length === 0) throw { code: "unreadable", message: "This page has no text." };
    this.made += 1;
    return {
      ...{ id: `capture-${this.made}`, tabId: id, scope },
      source: { url: at.url, title: at.title, capturedAt: 1 },
      blocks: text.map((t, i) => ({ id: `p${i + 1}`, kind: "paragraph", level: null, text: t })),
      characters: text.join("").length,
      omitted: { truncated: false, frames: 0, fields: 0 },
    };
  }
  private reveal(workspaceId: string, url: string, text: string) {
    const open = this.tabs.filter(
      (t) => t.workspaceId === workspaceId && this.live.get(t.id)?.url === url,
    );
    const at = open.find((t) => this.shown.has(t.id));
    if (!at) return { status: open[0] ? "hidden" : "not_open", tabId: open[0]?.id ?? null };
    const there = this.pages[url]?.text.some((t) => t.includes(text));
    return { status: there ? "shown" : "changed", tabId: at.id };
  }
}

export const core = new Core();

/** Stands in for `lib/ipc`. */
export async function fakeIpc(original: () => Promise<typeof import("../../lib/ipc")>) {
  const { AppError } = await original();
  return {
    AppError,
    on: core.on,
    onCall: () => {},
    call: async (command: string, args: Args) => {
      try {
        const answer = await core.run(command, structuredClone(args));
        return structuredClone(answer);
      } catch (e) {
        const { code, message } = e as { code?: string; message: string };
        throw new AppError(code ?? "internal", message);
      }
    },
  };
}

/**
 * jsdom has no layout, and a page needs a size to be put on screen. It is as
 * wide as what the conversation leaves of the window. Nothing else gets a size,
 * because the notebook's editor would try to work with it.
 */
export function layOut(taken: () => number): void {
  Element.prototype.getBoundingClientRect = function () {
    if (!this.classList.contains("browser-pane")) return new DOMRect();
    return new DOMRect(220, 48, 1220 - taken(), 800);
  };
}

/** What jsdom leaves out. */
export function fillWindow(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  document.hasFocus = () => core.keyboard === null;
  const idle = { didTimeout: false, timeRemaining: () => 10 };
  window.requestIdleCallback ??= (run) => window.setTimeout(run, 0, idle);
  window.cancelIdleCallback ??= (id) => window.clearTimeout(id);
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
  // The notebook's editor measures its text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

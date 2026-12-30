/**
 * The question being written on the home of Research, and what goes along with it. The
 * texts are read when they are chosen, so all that will be sent can be looked at first.
 * Nothing of it is in a research or a conversation until it is asked.
 */
import { batch, createEffect, createMemo, createRoot, createSignal, on } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { runtime, setTabs, tabs, workspace } from "../../lib/app-state";
import type { Chosen, NewSource, QuestionDraft, ResearchSource } from "../../lib/commands/research";
import type { Note, Notebook, PageCapture, ThreadDraft } from "../../lib/contracts";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { type ChoicePatch, emptyDraft, nextTurn, samePage, withChoice } from "../conversation";
import { NAME_IT } from "../conversation/cover-line";
import { labeled, pageMeant, planPrompt, wordsAbout } from "../handoff/plan";
import { siteName, siteUrl } from "../shell/sites";
import { tabTitle } from "../shell/tab-title";
import { asksForResearch } from "./aim";
import { fitTexts } from "./ask";
import {
  fromCapture,
  fromFile,
  fromNote,
  listed,
  many,
  quoted,
  readLoaded,
  whyNot,
} from "./collect";
import { wayOf } from "./ways";

const SAVE_DELAY = 400;
const blank = (): QuestionDraft => ({
  ...{ text: "", chosen: [], look: null, provider: null, model: null, effort: null },
});

export const [question, setQuestion] = createStore<QuestionDraft>(blank());
/** Things that are being read right now, by name. */
export const [reading, setReading] = createSignal<string[]>([]);
/** Something the person should know about what they added. */
export const [trouble, setTrouble] = createSignal<string | null>(null);
/** The project whose question this is. */
const [owner, setOwner] = createSignal<string | null>(null);

/* Keeping -------------------------------------------------------------- */

let timer: ReturnType<typeof setTimeout> | undefined;
let waiting: { workspaceId: string; draft: QuestionDraft | null } | null = null;
let writing: Promise<unknown> = Promise.resolve();

export function flushQuestion(): Promise<unknown> {
  clearTimeout(timer);
  const next = waiting;
  waiting = null;
  if (next) {
    writing = writing
      .catch(() => {})
      .then(() => call("research_save_draft", next))
      .catch((cause) => {
        waiting ??= next;
        throw cause;
      });
  }
  return writing;
}
onFlush(flushQuestion);

function keep(): void {
  const workspaceId = owner();
  if (!workspaceId) return;
  const draft = structuredClone(unwrap(question));
  waiting = { workspaceId, draft: draft.text || draft.chosen.length ? draft : null };
  clearTimeout(timer);
  timer = setTimeout(() => void flushQuestion().catch(() => {}), SAVE_DELAY);
}

let brings = 0;
/** `again` leaves what is on screen there until what was saved has come. */
async function bring(id: string, again = false): Promise<void> {
  brings += 1;
  const mine = brings;
  const before = again ? question.text : "";
  if (!again)
    batch(() => {
      setOwner(null);
      setQuestion(reconcile(blank()));
      setTrouble(null);
      setReading([]);
    });
  const saved = await call("research_draft", { workspaceId: id }).catch(() => null);
  if (mine !== brings || workspace()?.id !== id) return;
  if (again) {
    // Whoever types here meanwhile has the newest words.
    if (question.text === before && !waiting) setQuestion(reconcile({ ...blank(), ...saved }));
    return;
  }
  // What was typed while this was on its way comes after what was there.
  const typed = question.text;
  const text = [saved?.text, typed].filter(Boolean).join("\n");
  const chosen = [...(saved?.chosen ?? []), ...unwrap(question).chosen];
  setQuestion({ ...blank(), ...saved, text, chosen });
  setOwner(id);
  if (typed || (saved?.chosen.length ?? 0) < chosen.length) keep();
}

/** Brings back what was being written in this project. */
export function useQuestion(): void {
  createEffect(
    on(
      () => workspace()?.id,
      (id) => {
        if (!id || id === owner()) return;
        void flushQuestion().catch(() => {});
        void bring(id);
      },
    ),
  );
}

/** Another window has had Research meanwhile, so the question is read again. */
export async function questionAgain(): Promise<void> {
  const id = owner();
  // One that was never read here is read when it is shown.
  if (!id || id !== workspace()?.id) return;
  await flushQuestion().catch(() => {});
  await bring(id, true);
}

/**
 * Whether Nagi searches the web for it. A question by itself is what a research begins with,
 * so it does. Sources that were chosen are asked about, unless the words want more.
 */
export const looksUp = (): boolean => {
  const { look, chosen, text } = question;
  return look ?? (asksForResearch(text) || (!chosen.length && !wayOf(text)));
};

export function write(text: string): void {
  // Who asks for a research in words has changed their mind about only asking.
  const now = asksForResearch(text) && !asksForResearch(question.text);
  setQuestion({ text, ...(now ? { look: null } : {}) });
  keep();
}
/** For sending, a message like those in a conversation. */
export const asDraft = (): ThreadDraft => ({
  ...emptyDraft(),
  ...{ mode: "ask", text: question.text, helpers: false },
  ...{ provider: question.provider, model: question.model, effort: question.effort },
});
export function chooseWho(patch: ChoicePatch): void {
  setQuestion(withChoice(asDraft(), patch));
  keep();
}
/** For this question. The next one is looked up again unless it comes with sources. */
export function lookUp(look: boolean): void {
  setQuestion("look", look);
  keep();
}
export function clearQuestion(): void {
  setQuestion({ text: "", chosen: [], look: null });
  setTrouble(null);
  keep();
}

/* What will be sent ---------------------------------------------------- */

/** A chosen text as it goes into a message. Files and pages of notebooks have no address there. */
const captureOf = (source: NewSource, at: number): PageCapture => ({
  id: `chosen-${at}`,
  tabId: "",
  scope: source.kind === "selection" ? "selection" : "page",
  source: {
    url: source.url ?? `nagi:source/chosen-${at}`,
    title: source.title,
    capturedAt: source.text.capturedAt,
  },
  ...{ blocks: source.text.blocks, omitted: source.text.omitted },
  characters: source.text.blocks.reduce((n, b) => n + b.text.length, 0),
});

export const chosenSources = (): NewSource[] => question.chosen.flatMap((c) => c.sources);

/** The message exactly as it would go out now. */
export const message = createRoot(() =>
  createMemo(() => {
    const { fitted, said } = fitTexts(chosenSources().map(captureOf), true);
    const attachments = fitted.map((c, i) => ({
      ...{ kind: c.scope, id: c.id, title: c.source.title, label: `S${i + 1}` },
      ...{ source: c.source, tabId: "", blocks: c.blocks, omitted: c.omitted },
    }));
    const typed = question.text.trim();
    const page = labeled(attachments, pageMeant(typed, attachments));
    const naming = page ? `${NAME_IT}\n${wordsAbout(page)}` : NAME_IT;
    const text = !typed ? typed : looksUp() ? planPrompt(typed, false, page) : typed + naming;
    return { ...nextTurn([], { ...asDraft(), text, attachments }), said };
  }),
);

/* Adding --------------------------------------------------------------- */

const sameThing = (a: NewSource, b: NewSource) =>
  a.kind !== "selection" &&
  a.kind === b.kind &&
  (a.url ? !!b.url && samePage(a.url, b.url) : a.path === b.path && a.noteId === b.noteId);

/** Takes it in once. Choosing it again brings the newer text. */
function put(item: Omit<Chosen, "id">): void {
  const others = unwrap(question).chosen.flatMap((c) => {
    const sources = c.sources.filter((s) => !item.sources.some((n) => sameThing(s, n)));
    return sources.length ? [{ ...c, sources }] : [];
  });
  setQuestion("chosen", [...others, { ...item, id: crypto.randomUUID() }]);
  keep();
}
export function takeOut(id: string): void {
  setQuestion("chosen", (all) => all.filter((c) => c.id !== id));
  keep();
}

const reason = (cause: unknown) => (cause instanceof AppError ? cause.message : "Try again.");

/** Reads something for the question that is being written. False when nothing came of it. */
async function take(
  name: string,
  read: (workspaceId: string) => Promise<Omit<Chosen, "id">>,
  why: (cause: unknown) => string = (cause) =>
    `${quoted(name)} could not be added. ${reason(cause)}`,
): Promise<boolean> {
  const workspaceId = workspace()?.id;
  if (!workspaceId) return false;
  setTrouble(null);
  setReading((all) => [...all, name]);
  try {
    const item = await read(workspaceId);
    if (workspace()?.id !== workspaceId) return false;
    put(item);
    return true;
  } catch (cause) {
    if (workspace()?.id === workspaceId) {
      setTrouble((before) => [before, why(cause)].filter(Boolean).join(" "));
    }
    return false;
  } finally {
    setReading((all) => all.filter((_, i) => i !== all.indexOf(name)));
  }
}

/** Only pages on screen are loaded, so this one loads past the edge of the window. */
async function readUnseen(workspaceId: string, id: string): Promise<PageCapture> {
  if (runtime[id]?.live && !runtime[id]?.loading) {
    const now = await call("browser_read", { workspaceId, id, scope: "page" });
    if (now) return now;
  }
  const bounds = { x: innerWidth + 40, y: 0, width: Math.max(640, innerWidth), height: 900 };
  await call("browser_show", { id, bounds });
  try {
    return await readLoaded(workspaceId, id);
  } finally {
    await call("browser_hide", { id }).catch(() => {});
  }
}

const takeTab = (id: string, name: string) =>
  take(
    name,
    async (workspaceId) => {
      const source = fromCapture(await readUnseen(workspaceId, id));
      return { from: "page", title: source.title, sources: [source] };
    },
    (cause) => `${quoted(name)} ${whyNot(cause, id)}, so it was not added.`,
  );

export async function chooseTabs(ids: string[]): Promise<void> {
  // One after another, so they have the order they were chosen in.
  for (const id of ids) {
    const tab = tabs.find((t) => t.id === id);
    if (tab) await takeTab(id, tabTitle(tab));
  }
}
/** Opens the page in a tab, behind this, and reads it once it is there. False for no address. */
export async function chooseAddress(typed: string): Promise<boolean> {
  const url = siteUrl(typed);
  const workspaceId = workspace()?.id;
  if (!url || !workspaceId) return false;
  const open = tabs.find((t) => samePage(runtime[t.id]?.url ?? t.url, url));
  if (open) {
    void takeTab(open.id, tabTitle(open));
    return true;
  }
  try {
    const tab = await call("tab_create", { workspaceId, url });
    if (workspace()?.id === workspaceId) {
      setTabs(tabs.length, tab);
      void takeTab(tab.id, siteName(url));
    }
  } catch (cause) {
    setTrouble(`${siteName(url)} could not be opened. ${reason(cause)}`);
  }
  return true;
}
export const chooseFile = (path: string) =>
  take(path.split("/").at(-1) ?? path, async (workspaceId) => {
    const source = await fromFile(workspaceId, path);
    return { from: "file", title: source.title, sources: [source] };
  });
/** Refused when its notebook is hidden from AI: what is chosen here is read by an assistant. */
const allowed = (id: string, title: string) =>
  call("ai_check", { context: [{ kind: "note", id, title, content: "", sources: [] }] });
export const chooseNote = (note: Note) =>
  take(note.title.trim() || "Untitled", async () => {
    await allowed(note.id, note.title.trim() || "Untitled");
    const source = fromNote(note);
    return { from: "note", title: source.title, sources: [source] };
  });
/** Every page of a notebook that has text. */
export const chooseNotebook = (book: Notebook) => {
  const title = book.title.trim() || "Untitled";
  return take(title, async (workspaceId) => {
    await allowed(`notebook:${book.id}`, title);
    const notes = await call("note_list", { workspaceId, notebookId: book.id });
    const sources = notes.filter((n) => n.body.trim()).map(fromNote);
    if (!sources.length) throw new AppError("invalid", "Nothing is written in it yet.");
    return { from: "notebook", title, sources };
  });
};
/** Something kept in another research, with the text as it was kept there. */
export const chooseSaved = (source: ResearchSource) =>
  take(source.title, async (workspaceId) => {
    const { id, kind, url, path, noteId, title, capturedAt, omitted } = unwrap(source);
    await allowed(id, title);
    const blocks = await call("research_source_text", { workspaceId, id, opened: false });
    if (!blocks.length) throw new AppError("invalid", "Only its address was kept, without text.");
    const text = { capturedAt, blocks, omitted: { ...omitted } };
    return { from: kind, title, sources: [{ kind, url, path, noteId, title, text }] };
  });

export const extentOf = ({ from, sources }: Chosen): string => {
  if (from === "notebook") return many(sources.length, "page");
  const [only] = sources;
  if (only?.text.omitted.truncated) return "first part only";
  return only?.url ? siteName(only.url) : from === "file" ? "file" : "notebook page";
};
export const namesOf = (chosen: readonly Chosen[]) => listed(chosen.map((c) => quoted(c.title)));

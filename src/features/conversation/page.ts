/**
 * The page beside the conversation, and whether it goes along with the message being
 * written. It is read when the words are about it, or with every question where the
 * person chose that, and once more on Send, so that what goes out is what the page
 * says now. Everything it adds is on screen first and can be taken off.
 */
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { runtime, session, settings, tabs } from "../../lib/app-state";
import type { Handoff } from "../../lib/commands/handoffs";
import type { ContextAttachment, Note, PageCapture, Tab, Workspace } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { AI, accessFor, hostOf, isPersonal, type SiteAccess } from "../../lib/prefs/ai";
import { tabTitle } from "../shell/tab-title";
import {
  type About,
  aboutPage,
  couldBeAbout,
  namesPage,
  speaksOf,
  type Vocabulary,
  vocabulary,
} from "./about";
import { handing, pageChoice, setPageChoice, usesPage } from "./handing";
import {
  allRead,
  clearPlaced,
  gather,
  Left,
  problemWith,
  type Reader,
  reader,
  readPage,
  WORTH_SUMMARIZING,
  waysOn,
} from "./read";
import { samePage } from "./reveal";
import {
  addCapture,
  currentPlace,
  draft,
  type NoticeAction,
  patchDraft,
  removeContext,
  turn,
} from "./state";
import { contextKey, isSource, OFF } from "./turn";

export type Source = Extract<ContextAttachment, { kind: "page" | "selection" }>;

/** Typing goes on for a while after the words that say what a message is about. */
const PAUSE = 450;
/** More tabs than this are chosen by hand. */
const MOST_TABS = 3;

interface Shell {
  /** Other open pages, in the order of the tabs. */
  others: () => Tab[];
  chooseTabs: () => void;
  /** Takes the last answer to Build. Nothing is sent. */
  continueInBuild: () => void;
  /** Shows another conversation where the person is. */
  openConversation: (thread: { id: string; workspaceId: string }) => void;
  showNote: (note: Note) => void;
  /** Goes to a research or a build that was started from a conversation. */
  openHandoff: (item: Handoff) => void;
  /** Goes to another project and stays in this place. */
  openProject: (project: Workspace) => Promise<unknown>;
  /** Lets the person choose a folder and opens it. */
  openFolder: () => void;
  /** Opens the built-in sample project with its live page and notebook. */
  openSample: () => void;
  /** Asks whether a project may run things, before anything is built in it. */
  trust: (project: Workspace) => void;
}
const nothing = () => {};
let links: Shell = {
  ...{ others: () => [], chooseTabs: nothing, continueInBuild: nothing, showNote: nothing },
  ...{ openConversation: nothing, openHandoff: nothing, trust: nothing },
  ...{ openProject: async () => {}, openFolder: nothing, openSample: nothing },
};
/** What only the window around the conversation can do. */
export const shell = () => links;
export const onPages = (now: Shell) => {
  links = now;
};

/** What a message needs from the pages that are open. */
interface Need extends Pick<About, "all" | "gist"> {
  what: NonNullable<About["what"]>;
  /** The words ask for it. Otherwise the person wants the page with every question. */
  asked: boolean;
}

export interface Trouble {
  text: string;
  actions: NoticeAction[];
  /** Pasting the text by hand is a way on. */
  paste: boolean;
}

/**
 * "goes": it is part of the message. "will": it is added as soon as the question is
 * about it. "every": to every question. "off": the person turned its site off. "left":
 * it was taken off this message.
 */
export type PageState = "none" | "will" | "every" | "reading" | "goes" | "off" | "left" | "trouble";

/** What was added here rather than by the person, so only this may take it off again. */
const own = new Set<string>();

const words = (item: Pick<Source, "blocks">) => item.blocks.map((b) => b.text).join("\n");
const offKey = (url: string) => `${OFF}${url.slice(0, 300)}`;

/** `shown` is false for a conversation that is in the window but not on screen. */
export function createPage(pageId: () => string | null, shown: () => boolean) {
  const [busy, setBusy] = createSignal<"typing" | "sending" | null>(null);
  const [trouble, setTrouble] = createSignal<(Trouble & { url: string }) | null>(null);
  /** The person wants the page even though text is selected on it. */
  const [whole, setWhole] = createSignal(false);
  /** The words of the page on screen, to tell a question about it. They stay in this window. */
  const [seen, setSeen] = createSignal<{ of: string; words: Vocabulary } | null>(null);
  /** Changes with every reading, so an older one can tell that it is no longer wanted. */
  let job = 0;

  const ai = () => settings()?.ai ?? AI;
  const here = createMemo(() => {
    const id = pageId();
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return null;
    const now = runtime[tab.id];
    return {
      id: tab.id,
      url: now?.url || tab.url,
      title: tabTitle(tab),
      icon: now?.favicon ?? null,
      warning: !!now?.warning,
      loading: !!now?.loading,
    };
  });
  /** What the words were taken from. A page that is still arriving has more to say later. */
  const sight = () => {
    const at = here();
    return at ? JSON.stringify([at.id, at.url, at.title, at.loading]) : "";
  };
  const access = (): SiteAccess => accessFor(ai(), here()?.url ?? "");
  const isHere = (item: Source) => {
    const at = here();
    return !!at && samePage(at.url, item.source.url, item.tabId === at.id);
  };
  const leftOff = () => draft().left.includes(offKey(here()?.url ?? ""));

  /** What the message would take from the page if it were not taken off. */
  const wanted = createMemo((): Need | null => {
    const { text, mode, attachments } = draft();
    // A research or a build takes the page as a whole, or not at all.
    if (handing()) {
      const at = here();
      // Mail, a bank or a sign-in page goes there only when the person adds it.
      if (at && pageChoice() !== true && isPersonal(hostOf(at.url))) return null;
      return usesPage() && at ? { what: "page", all: false, gist: false, asked: true } : null;
    }
    const about = aboutPage(text, mode === "build");
    const chosen = attachments.some((a) => !own.has(contextKey(a)) && !(isSource(a) && isHere(a)));
    // "Explain this" beside a note that was just added is about the note.
    if (about?.what && !(about.what === "this" && chosen)) {
      const { what, all, gist } = about;
      return { what, all, gist, asked: true };
    }
    const at = here();
    if (mode !== "ask" || !at || !text.trim() || at.warning) return null;
    // A question in the page's own words is about it too, unless something else was chosen.
    // Mail, a bank or a sign-in page is only read when the question asks for it.
    const always = access() === "always";
    const open = access() !== "never" && !isPersonal(hostOf(at.url));
    const free = open && !chosen && !about;
    const known = seen();
    const named =
      free && (namesPage(text, at.title) || (known?.of === sight() && speaksOf(text, known.words)));
    return always || named ? { what: "page", all: false, gist: false, asked: false } : null;
  });
  const need = () => (leftOff() ? null : wanted());

  /** What goes along of the page on screen. Something just added comes before what was sent before. */
  const item = createMemo(() => turn().context.filter(isSource).findLast(isHere) ?? null);

  /** Only the page's own words can tell whether this question is about it. */
  const unsure = createMemo(() => {
    const { text, mode, attachments } = draft();
    const at = here();
    if (!at || at.warning || mode !== "ask" || handing() || wanted() || item()) return false;
    if (seen()?.of === sight() || access() !== "ask" || isPersonal(hostOf(at.url))) return false;
    return attachments.length === 0 && !aboutPage(text) && couldBeAbout(text);
  });
  /** Looks at the page on this computer, and adds nothing. A page that can't be read tells nothing. */
  async function look(): Promise<void> {
    const at = here();
    const of = sight();
    if (!at) return;
    const page = await reader()
      .take(at.id, "page")
      .catch(() => null);
    if (of === sight()) setSeen({ of, words: vocabulary(page ? words(page) : "") });
  }

  const state = (): PageState => {
    // Looking whether a page has changed is not worth a word until it holds up Send.
    if (busy() === "sending" || (busy() && !item())) return "reading";
    if (trouble()) return "trouble";
    if (!here()) return "none";
    if (item()) return "goes";
    if (here()?.warning) return need()?.asked ? "trouble" : "off";
    if (access() === "never") return need()?.asked ? "trouble" : "off";
    if (leftOff() && wanted()) return "left";
    // It starts as soon as the person stops typing.
    if (need()) return "reading";
    return access() === "always" && draft().mode === "ask" ? "every" : "will";
  };

  /* Reading ------------------------------------------------------------ */

  /** Pages a comparison is with: the one beside this, the only other one, or all of them. */
  const partners = (all: boolean): Tab[] | "choose" => {
    const others = shell().others();
    const beside = others.find((t) => t.id === session.splitTabId || t.id === session.activeTabId);
    if (!all && session.splitTabId && beside) return [beside];
    return others.length > (all ? MOST_TABS : 1) ? "choose" : others;
  };

  class Stuck extends Error {
    constructor(readonly trouble: Trouble) {
      super(trouble.text);
    }
  }
  const stuck = (text: string, actions: NoticeAction[] = [], paste = false) =>
    new Stuck({ text, actions, paste });

  async function take(read: Reader, wants: Need, id: string): Promise<PageCapture[]> {
    const again = { label: "Try again", run: () => void readNow() };
    if (wants.what === "tabs") {
      const others = partners(wants.all);
      if (others === "choose") {
        const label = "Choose tabs…";
        throw stuck("Several other tabs are open.", [{ label, run: shell().chooseTabs }]);
      }
      if (others.length === 0) throw stuck("No other page is open to compare it with.", [again]);
      const { pages, problem } = await gather(read, [id, ...others.map((t) => t.id)]);
      if (problem) throw stuck(problem, [again]);
      return pages;
    }
    if (wants.what !== "page" && ai().useSelection && !whole()) {
      const chosen = await read.take(id, "selection").catch((cause) => {
        // Nothing can be selected in a PDF as far as Nagi can see, but it has a page.
        if (wants.what === "this" && problemWith(id, cause).whole) return null;
        throw cause;
      });
      const enough = !wants.gist || (chosen?.characters ?? 0) >= WORTH_SUMMARIZING;
      if (chosen && (enough || wants.what === "passage")) return [chosen];
      if (wants.what === "passage") {
        // It was selected when it was read, and it is on screen in the message.
        if (draft().attachments.some((a) => a.kind === "selection" && isHere(a))) return [];
        throw stuck("Nothing is selected on the page.", [
          { label: "Use the whole page", run: useWhole },
          again,
        ]);
      }
    }
    const page = await read.take(id, "page");
    return page ? [page] : [];
  }

  /** Puts what was read into the message, unless the same words are going along already. */
  function put(captures: PageCapture[]): boolean {
    const going = (c: PageCapture) =>
      turn()
        .context.filter(isSource)
        .find((a) => a.kind === c.scope && a.source.url === c.source.url && words(a) === words(c));
    const fresh = captures.filter((c) => !going(c));
    if (fresh.length) clearPlaced(fresh.map((c) => c.source.url));
    const kept = new Set<string>();
    for (const capture of captures) {
      const same = going(capture);
      if (same) {
        kept.add(contextKey(same));
        continue;
      }
      const before = draft().attachments.filter((a) => a.kind === "page" && isSource(a));
      const byHand = before.some(
        (a) => isSource(a) && a.source.url === capture.source.url && !own.has(contextKey(a)),
      );
      const key = `${capture.scope}:${capture.id}`;
      // Known first, because the line looks it up as soon as it is there.
      if (!byHand) own.add(key);
      if (!addCapture(capture)) return false;
      kept.add(key);
    }
    if (captures.length) drop((key) => !kept.has(key));
    return true;
  }

  /** Takes off what was added here and is no longer wanted. */
  function drop(which: (key: string, item: Source) => boolean): void {
    const all = draft().attachments;
    const kept = all.filter(
      (a) => !isSource(a) || !own.has(contextKey(a)) || !which(contextKey(a), a),
    );
    if (kept.length < all.length) patchDraft({ attachments: kept });
  }

  const explain = (cause: unknown, at: { id: string; url: string }): Trouble => {
    if (cause instanceof Stuck) return cause.trouble;
    const problem = problemWith(at.id, cause);
    const actions = waysOn(at.id, problem, () => void readNow(), useWhole);
    return { text: `This page ${problem.why}. ${problem.so}`, actions, paste: !!problem.paste };
  };

  /** Reads what is needed. False when nothing could be added, with the reason on the line. */
  async function readFor(why: "typing" | "sending"): Promise<boolean> {
    const wants = need();
    const at = here();
    if (!wants || !at) return true;
    job += 1;
    const mine = job;
    const place = currentPlace();
    batch(() => {
      setBusy(why);
      setTrouble(null);
    });
    try {
      const captures = await take(reader(), wants, at.id);
      if (mine !== job) return false;
      if (put(captures)) return true;
      // The reason is above the message already.
      setTrouble({ text: "This page was not added.", actions: [], paste: false, url: at.url });
      return false;
    } catch (cause) {
      if (mine !== job || cause instanceof Left || place !== currentPlace()) return false;
      setTrouble({ ...explain(cause, at), url: at.url });
      return false;
    } finally {
      if (mine === job) setBusy(null);
    }
  }
  /** Send reads for itself, and nothing may come between. */
  const readNow = async () => busy() === "sending" || readFor("typing");
  function useWhole(): void {
    setWhole(true);
    void readNow();
  }
  const stop = () => {
    job += 1;
    setBusy(null);
  };

  /** Everything that decides whether, and what, has to be read. */
  const task = createMemo(() => {
    const at = here();
    return JSON.stringify([need(), at?.id, at?.url, at?.warning, access(), ai().useSelection]);
  });
  createEffect(
    on(task, () => {
      // Send reads the page itself, and says what went wrong.
      if (busy() === "sending") return;
      stop();
      batch(() => {
        setTrouble(null);
        setWhole(false);
      });
      const wants = need();
      const off = access() === "never" || !!here()?.warning;
      drop((_, a) => !wants || off || (wants.what !== "tabs" && !isHere(a)));
      if (!wants || !here() || off || !shown()) return;
      const added = draft().attachments.filter(isSource);
      if (wants.what === "tabs" ? added.length > 1 : added.some(isHere)) return;
      const wait = setTimeout(() => void readNow(), PAUSE);
      onCleanup(() => clearTimeout(wait));
    }),
  );
  // Only once per page, and only when someone has stopped typing a question.
  createEffect(
    on([unsure, sight, () => draft().text], ([looks]) => {
      if (!looks || !shown() || busy()) return;
      const wait = setTimeout(() => void look(), PAUSE);
      onCleanup(() => clearTimeout(wait));
    }),
  );
  // What the person adds instead of a page that can't be read is their answer to that.
  createEffect(
    on(
      () => draft().attachments.filter((a) => !own.has(contextKey(a))).length,
      (now, before = now) => {
        if (now <= before || !trouble() || !shown()) return;
        if (need()?.what === "tabs") setTrouble(null);
        else leaveOut();
      },
    ),
  );
  onCleanup(stop);

  /* What the person does --------------------------------------------- */

  /** Keeps the page off this message, also when its words ask for it. */
  const leaveOut = () => {
    const at = here();
    const gone = turn().context.filter((a) => isSource(a) && isHere(a));
    stop();
    batch(() => {
      setTrouble(null);
      if (gone.length) removeContext(...gone.map(contextKey));
      // Taken off as well: another page would otherwise come back with it.
      if (wanted()) patchDraft({ left: [...new Set([...draft().left, offKey(at?.url ?? "")])] });
    });
  };
  const putBack = () => {
    const at = here();
    patchDraft({ left: draft().left.filter((k) => k !== offKey(at?.url ?? "")) });
    if (handing()) setPageChoice(true);
    else if (at && !need()) void readPage(at.id, "page");
  };

  /**
   * Runs before a message is sent. It goes only when this is true. Otherwise the line
   * says why, and the message stays as it is.
   */
  async function prepare(): Promise<boolean> {
    if (busy() === "sending") return false;
    stop();
    setBusy("sending");
    const mine = job;
    const added = await allRead();
    if (added && unsure()) await look();
    if (mine === job) setBusy(null);
    if (!added || mine !== job) return false;
    const wants = need();
    if (!wants) return true;
    const sources = turn().context.filter(isSource);
    if (!here()) {
      if (wants.what === "this" || sources.length) return true;
      setTrouble({ ...nowhere(), url: "" });
      return false;
    }
    if (here()?.warning) {
      setTrouble({ ...explainWarning(), url: here()?.url ?? "" });
      return false;
    }
    if (access() === "never") {
      setTrouble({ ...explainOff(), url: here()?.url ?? "" });
      return false;
    }
    const compared = draft().attachments.filter(isSource);
    if (wants.what === "tabs" && compared.filter((a) => !own.has(contextKey(a))).length > 1) {
      return true;
    }
    // The line has said that this page can't be read, and the question is not about it.
    // It may have come right since, so it is tried once more before the question goes alone.
    if (!wants.asked && trouble()) return (await readFor("sending")) || trouble() !== null;
    return readFor("sending");
  }

  /** No page is beside this conversation, as in Build. The tab that was open last is one press away. */
  const nowhere = (): Trouble => {
    const last = tabs.find((t) => t.id === session.activeTabId && /^https?:/.test(t.url));
    if (!last) return { text: "No page is open here.", actions: [], paste: true };
    const use = async () => {
      await readPage(last.id, "page");
      // It is in the message now, or the notice above it says why not.
      setTrouble(null);
    };
    const title = tabTitle(last);
    const name = title.length > 40 ? `${title.slice(0, 39).trimEnd()}…` : title;
    return {
      text: "No page is beside this conversation.",
      actions: [{ label: `Add “${name}”`, run: () => void use() }],
      paste: true,
    };
  };

  const explainWarning = (): Trouble => ({
    text: "This page is showing a safety warning, not the site. Nothing was read.",
    actions: [],
    paste: false,
  });

  const explainOff = (): Trouble => {
    const at = here() as { id: string; url: string };
    const problem = problemWith(at.id, new AppError("not_allowed", ""));
    return {
      text: `This page ${problem.why}.`,
      actions: waysOn(at.id, problem, () => void readNow()),
      paste: true,
    };
  };

  return {
    here,
    item,
    state,
    access,
    /** Why the page can't go along, or what has to be decided first. */
    trouble: (): Trouble | null =>
      trouble() ??
      (state() === "trouble" && here()
        ? here()?.warning
          ? explainWarning()
          : explainOff()
        : null),
    sending: () => busy() === "sending",
    /** The words of this message ask for the page. */
    asked: () => !!need()?.asked,
    /** Text that was selected goes along because the words did not say "page". */
    couldBeWhole: () => item()?.kind === "selection" && own.has(contextKey(item() as Source)),
    useWhole,
    leaveOut,
    putBack,
    prepare,
  };
}
export type PageBeside = ReturnType<typeof createPage>;

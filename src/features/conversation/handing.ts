/**
 * The message being written, when it asks for a research or a build of its own: what goes
 * along, and the ways to change that. Nothing starts before Send.
 */
import { createEffect, createMemo, createRoot, createSignal, on } from "solid-js";
import { session, workspace, workspaces } from "../../lib/app-state";
import type { AgentProvider, Workspace } from "../../lib/contracts";
import { writtenFor } from "../handoff/written";
import { newBuild } from "../t3";
import {
  canUse,
  chosenProvider,
  conversation,
  draft,
  patchDraft,
  providers,
  runs,
  usual,
} from "./state";
import { contextKey, isSource, replyText } from "./turn";
import { buildWish, nameOfBuild, type Wish, wishIn } from "./wish";

/** The person wants an ordinary answer to these words. */
const [declined, setDeclined] = createSignal(false);
const [pageChoice, setPageChoice] = createSignal<boolean | null>(null);
const [talkChoice, setTalkChoice] = createSignal<boolean | null>(null);
/** The project to build in, or a new one. */
const NEW = "new";
const [projectChoice, setProjectChoice] = createSignal<string | null>(null);
/** Whether a research goes on to a build. */
const [nextChoice, setNextChoice] = createSignal<boolean | null>(null);

export { NEW, pageChoice, setNextChoice, setPageChoice, setProjectChoice, setTalkChoice };

export const handing = createRoot(() => {
  const wish = createMemo((): Wish | null => {
    const { text, mode } = draft();
    // The new Build has its own conversations, so what is to be built from here starts one there.
    if (mode === "build") {
      return newBuild() && session.layout !== "build" && text.trim() ? buildWish(text) : null;
    }
    const found = wishIn(text);
    // In Build the message box itself is the place to build.
    return found?.kind === "build" && session.layout === "build" ? null : found;
  });
  /** Whether the conversation was changed for another one, counted. */
  let before: { id: string | undefined; text: string } = { id: undefined, text: "" };
  const changed = createMemo((times: number) => {
    const now = { id: conversation.open?.thread.id, text: draft().text };
    // A new conversation gets its id while its first message is written. That is no other one.
    const same = now.id === before.id || (!before.id && now.text === before.text);
    before = now;
    return same ? times : times + 1;
  }, 0);
  const empty = createMemo(() => draft().text.trim() === "");
  const kind = createMemo(() => wish()?.kind);
  createEffect(
    on([empty, changed, kind], () => {
      setDeclined(false);
      setPageChoice(null);
      setTalkChoice(null);
      setProjectChoice(null);
      setNextChoice(null);
    }),
  );
  return () => (declined() ? null : wish());
});
export const justAsk = () => {
  if (draft().mode === "build") patchDraft({ mode: "ask" });
  setDeclined(true);
};

/** Something was said here that can go along. */
const hasWritten = () => writtenFor(conversation.open?.thread.id).length > 0;
export const hasTalk = () => runs().some((r) => replyText(r)) || hasWritten();
export const usesPage = () => pageChoice() ?? handing()?.page ?? false;
/** What this conversation takes along beside its words, by name, so nothing goes unseen. */
export const alsoGoes = (): { pages: string[]; researches: string[] } => {
  const { left, attachments } = draft();
  const known = new Set([
    ...left,
    ...attachments.filter(isSource).flatMap((a) => [contextKey(a), a.source.url]),
  ]);
  const pages = runs()
    .filter((r) => !known.has(r.id))
    .flatMap((r) => r.context)
    .filter(isSource)
    .filter(
      (a) => !known.has(contextKey(a)) && !known.has(a.source.url) && known.add(a.source.url),
    );
  const found = writtenFor(conversation.open?.thread.id).filter((a) => !known.has(contextKey(a)));
  return { pages: pages.map((a) => a.title), researches: found.map((a) => a.title) };
};
/** What was just looked up here is what a build here is about, also when nobody says so. */
export const usesTalk = () => hasTalk() && (talkChoice() ?? (handing()?.talk || hasWritten()));

/** What to build once the research is there, in the person's words, or null. */
export const buildsNext = (): string | null => {
  const wish = handing();
  if (wish?.kind !== "research" || nextChoice() === false) return null;
  return wish.next ?? (nextChoice() ? "Build what this research is about." : null);
};
/** Something is built, now or after the research. */
export const willBuild = () =>
  !!handing()?.parallel || handing()?.kind === "build" || buildsNext() !== null;

/** Projects a build could be in, the open one first. */
export const projects = (): Workspace[] => {
  const here = workspace();
  const others = workspaces()
    .filter((w) => w.path !== null && w.id !== here?.id)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  return here?.path ? [here, ...others] : others;
};
/** Where the build would be: the open project, the chosen one, or none for a new one. */
export const buildsIn = (): Workspace | undefined => {
  const chosen = projectChoice();
  return projects().find((w) => (chosen ? w.id === chosen : w.id === workspace()?.id));
};

/** What a new project is called, from the words that ask for it. */
export function newName(words: string, about: string): string {
  const wish = handing();
  const plain = about
    .replace(/^(?:Conversation|Brief): /, "")
    .replace(/\s+/g, " ")
    .trim();
  const topic = wish?.next ? wish.topic : "";
  const name = nameOfBuild(words) || topic || plain;
  const short = name.length > 40 ? `${name.slice(0, 41).replace(/\s+\S*$/, "")}` : name;
  return short ? short.charAt(0).toUpperCase() + short.slice(1) : "New project";
}

/** Who builds: the one from the settings, or else the one that answers here. */
export function builder(): AgentProvider | undefined {
  // The picker below says who builds then.
  if (draft().mode === "build") return chosenProvider();
  const all = providers() ?? [];
  const set = usual("build").provider;
  if (set) return all.find((p) => p.id === set);
  const here = chosenProvider();
  return here && canUse(here, "build") ? here : all.find((p) => canUse(p, "build"));
}

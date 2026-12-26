/**
 * The message being written, when it asks for a research or a build of its own: what goes
 * along, and the ways to change that. Nothing starts before Send.
 */
import { createEffect, createMemo, createRoot, createSignal, on } from "solid-js";
import { session, workspace, workspaces } from "../../lib/app-state";
import type { AgentProvider, Workspace } from "../../lib/contracts";
import { canUse, chosenProvider, conversation, draft, providers, runs, usual } from "./state";
import { replyText } from "./turn";
import { type Wish, wishIn } from "./wish";

/** The person wants an ordinary answer to these words. */
const [declined, setDeclined] = createSignal(false);
const [pageChoice, setPageChoice] = createSignal<boolean | null>(null);
const [talkChoice, setTalkChoice] = createSignal<boolean | null>(null);
const [projectChoice, setProjectChoice] = createSignal<string | null>(null);

export { setPageChoice, setProjectChoice, setTalkChoice };

export const handing = createRoot(() => {
  const wish = createMemo((): Wish | null => {
    const { text, mode } = draft();
    if (mode !== "ask") return null;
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
    }),
  );
  return () => (declined() ? null : wish());
});
export const justAsk = () => setDeclined(true);

/** Something was said here that can go along. */
export const hasTalk = () => runs().some((r) => replyText(r));
export const usesPage = () => pageChoice() ?? handing()?.page ?? false;
export const usesTalk = () => hasTalk() && (talkChoice() ?? handing()?.talk ?? false);

/** Projects a build could be in, the open one first. */
export const projects = (): Workspace[] => {
  const here = workspace();
  const others = workspaces()
    .filter((w) => w.path !== null && w.id !== here?.id)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  return here?.path ? [here, ...others] : others;
};
/** Where the build would be. Without an open project the person chooses, never Nagi. */
export const buildsIn = (): Workspace | undefined => {
  const chosen = projectChoice();
  return projects().find((w) => (chosen ? w.id === chosen : w.id === workspace()?.id));
};

/** Who builds: the one from the settings, or else the one that answers here. */
export function builder(): AgentProvider | undefined {
  const all = providers() ?? [];
  const set = usual("build").provider;
  if (set) return all.find((p) => p.id === set);
  const here = chosenProvider();
  return here && canUse(here, "build") ? here : all.find((p) => canUse(p, "build"));
}

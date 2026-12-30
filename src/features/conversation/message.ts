/**
 * The rules for sending what stands in a message box. The box of Browse and Research and the
 * one of Build look different, and what may go out, and why not, is the same for both.
 */
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import { AppError } from "../../lib/ipc";
import { builder, buildsIn, handing, usesPage, usesTalk, willBuild } from "./handing";
import { type createPage, shell } from "./page";
import {
  activeRun,
  chosenProvider,
  currentPlace,
  draft,
  loadProviders,
  newRecipient,
  providers,
  providersError,
  removeContext,
  runs,
  send,
  sending,
  setNotice,
  turn,
  unready,
  whyNot,
} from "./state";
import { contextKey, isActive } from "./turn";
import { isUpload } from "./uploads";

export const inWords = (e: unknown) =>
  e instanceof AppError ? e.message : "That didn't work. Try again.";

export interface Blocked {
  text: string;
  action?: { label: string; run: () => void };
  actions?: { label: string; run: () => void }[];
}

/** Everything from before, not only what fits now: the rest would move up. */
export const leaveEarlier = () => {
  const done = runs().filter((r) => !isActive(r.state));
  removeContext(
    ...done.flatMap((r) => [r.id, ...r.context.map(contextKey)]),
    ...turn().reports.map(contextKey),
  );
};

export function createMessage(at: { page: ReturnType<typeof createPage>; onTrust: () => void }) {
  const building = () => draft().mode === "build";
  /** A build or a research is being started from what was just sent. */
  const [starting, setStarting] = createSignal(false);
  const [waiting, setWaiting] = createSignal(false);
  let ticket = 0;
  const cancel = () => {
    ticket++;
    setWaiting(false);
  };
  onCleanup(cancel);
  const canWait = () => (!building() || !!handing()) && !providers();
  const lookAgain = { label: "Check again", run: () => void loadProviders(true).catch(() => {}) };

  /** Why Send is off, when the reason is not simply an empty box. */
  const blocked: Accessor<Blocked | null> = () => {
    if (waiting())
      return {
        text: "Waiting to find an assistant before sending.",
        action: { label: "Don’t send", run: cancel },
      };
    const error = providersError();
    if (!providers()) return error ? { text: error, action: lookAgain } : null;
    const here = workspace();
    const wish = handing();
    if (wish && !wish.topic && !usesTalk() && !usesPage() && !draft().attachments.length) {
      return { text: "There is nothing here to start from yet. Say what it should be about." };
    }
    if (wish && willBuild()) {
      const into = buildsIn();
      if (into && !into.trusted) {
        return {
          text: `Building can run code from ${into.name}. Trust the project first.`,
          action: { label: "Review and trust…", run: () => shell().trust(into) },
        };
      }
      const who = builder();
      const why = who ? whyNot(who, "build") : unready("build");
      if (why) return { text: why, action: lookAgain };
      if (wish.kind === "build") return null;
    }
    if (building() && !here?.path) {
      return {
        text: "Building needs a project folder.",
        actions: [
          { label: "Open one", run: () => shell().openFolder() },
          { label: "Try a sample project", run: () => shell().openSample() },
        ],
      };
    }
    if (building() && !here?.trusted) {
      return {
        text: `Building can run code from ${here?.name}. Trust the project first.`,
        action: { label: "Review and trust…", run: at.onTrust },
      };
    }
    const p = chosenProvider();
    if (!p) return { text: unready(draft().mode), action: lookAgain };
    const why = whyNot(p, draft().mode);
    if (why) return { text: why };
    return turn().problem && !handing() ? { text: turn().problem as string } : null;
  };
  /** For a research it is about what goes along, and the line names who builds. */
  const stranger = () => {
    const wish = handing();
    return !wish || (wish.kind === "research" && usesTalk()) ? newRecipient() : undefined;
  };
  const hasContent = () =>
    draft().text.trim() !== "" || (building() && draft().attachments.some(isUpload));
  const ready = () =>
    (canWait() || !!chosenProvider() || handing()?.kind === "build") &&
    !blocked() &&
    !stranger() &&
    !starting() &&
    hasContent() &&
    !sending() &&
    !at.page.sending();

  /** Shows everything that goes along with a research or a build, to read and to change. */
  const look = async (): Promise<void> => {
    if (starting() || at.page.sending() || !(await at.page.prepare()) || !handing()) return;
    const { lookOver } = await import("../handoff/start");
    lookOver();
  };

  /** Sends what stands there, once the page beside it was read again. */
  const go = async (): Promise<void> => {
    if (!ready() || activeRun()) return;
    if (canWait()) {
      const mine = ++ticket;
      // What the person wrote, and beside what. The page may put its own text along meanwhile.
      const context = () =>
        JSON.stringify([
          currentPlace(),
          workspace()?.id,
          session.activeTabId,
          session.splitTabId,
          draft().mode,
          draft().text,
          handing()?.kind,
        ]);
      const original = context();
      const from = currentPlace();
      setWaiting(true);
      await loadProviders().catch(() => {});
      if (mine !== ticket) return;
      setWaiting(false);
      if (!providers()) return;
      if (context() !== original) {
        if (currentPlace() !== from) return;
        return void setNotice(
          "Something changed before this could be sent. Send it when it is right.",
        );
      }
      if (!ready() || activeRun()) return;
    }
    // What the page says now goes along, or nothing is sent and its line says why.
    const whole = await at.page.prepare();
    if (!whole || !ready()) return;
    if (!handing()) {
      await send();
      return;
    }
    setStarting(true);
    const { handOver } = await import("../handoff/start");
    await handOver().finally(() => setStarting(false));
  };

  return { blocked, stranger, ready, starting, look, go };
}

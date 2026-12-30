/** Takes a message from the conversation and starts the research or the build it asks for. */
import { unwrap } from "solid-js/store";
import { session, setWorkspaces, workspace, workspaces } from "../../lib/app-state";
import type { Handoff } from "../../lib/commands/handoffs";
import type { AgentRun, ContextAttachment, PageSource, ThreadDraft } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { toNote } from "../conversation/citations";
import {
  builder,
  buildsIn,
  buildsNext,
  handing,
  newName,
  setProjectChoice,
  usesTalk,
} from "../conversation/handing";
import { shell } from "../conversation/page";
import {
  canUse,
  chosenEffort,
  chosenModel,
  chosenProvider,
  conversation,
  draft,
  filed,
  loadProviders,
  patchDraft,
  providers,
  refreshList,
  returnMessage,
  runs,
  setNotice,
  takeMessage,
  unready,
  usual,
  whyNot,
} from "../conversation/state";
import { contextKey, isSource, replyText } from "../conversation/turn";
import { isUnseen } from "../conversation/unseen";
import { firstLine } from "../conversation/words";
import { MAX_ATTACHMENTS } from "../notebook/limits";
import { aimOf } from "../research/aim";
import { current } from "../research/state";
import { takeIn } from "../spaces/state";
import { setLooking } from "./looking";
import { preparePrompts, writingCards } from "./prompts";
import { from, handoffOf } from "./state";
import { loadWritten, writtenFor } from "./written";

/** Newest first counts: the end of a long conversation is what it is about by now. */
const MOST_TALK = 40_000;

/** What was said here, as one note with its sources. */
export function talkNote(id: string, title: string, all: AgentRun[]): ContextAttachment | null {
  const sources: PageSource[] = [];
  const parts: string[] = [];
  let room = MOST_TALK;
  for (const run of all.filter((r) => replyText(r)).reverse()) {
    const reply = toNote(replyText(run), run.context);
    const part = `The user:\n${run.text.trim()}\n\nThe answer:\n${reply.body}`;
    if (part.length > room && parts.length) break;
    parts.unshift(part.slice(0, room));
    room -= part.length;
    sources.push(...reply.sources.filter((s) => part.includes(`[^${s.id}]`)));
  }
  if (!parts.length) return null;
  const known = new Set<string>();
  return {
    ...{ kind: "note", id: `talk:${id}`, title: `Conversation: ${title}` },
    content: parts.join("\n\n---\n\n"),
    sources: sources.filter((s) => !known.has(s.id) && known.add(s.id)),
  };
}

/** The research that is open with this conversation, which then goes on instead of a new one. */
export const goesOnIn = () => {
  const open = current();
  const here = conversation.open?.thread.id;
  return session.layout === "research" && open && open.threadId === here ? open : undefined;
};

/** The conversation, what was looked up from it, and the pages it was given, each once and as it was read last. */
function cameBefore(
  threadId: string,
  title: string,
  said: AgentRun[],
  own: ContextAttachment[],
  left: Iterable<string>,
): { talk: ContextAttachment[]; pages: ContextAttachment[] } {
  const known = new Set([...left, ...own.map(contextKey)]);
  const urls = new Set(own.filter(isSource).map((a) => a.source.url));
  const pages = said
    .flatMap((r) => r.context)
    .filter(isSource)
    .reverse()
    .filter((a) => !known.has(contextKey(a)) && !urls.has(a.source.url) && urls.add(a.source.url))
    // Hidden from AI since they were read: not sent along again.
    .filter((a) => !isUnseen(a));
  const note = talkNote(threadId, title, said);
  const found = structuredClone(writtenFor(threadId).map((a) => unwrap(a)));
  return {
    talk: [
      ...(note ? [note] : []),
      ...found.filter((a) => !known.has(contextKey(a)) && !isUnseen(a)),
    ],
    pages,
  };
}

/** Looks up on the web what a reply could only answer from what it had. */
export async function researchThis(run: AgentRun): Promise<void> {
  const here = workspace();
  const open = conversation.open?.thread;
  const using = chosenProvider();
  if (!here || !open || !using) return;
  const why = whyNot(using, "ask");
  if (why) return void setNotice(why);
  const into = goesOnIn();
  const said = runs().map((r) => structuredClone(unwrap(r)));
  const { talk, pages } = cameBefore(open.id, open.title, said, [], []);
  const asked = structuredClone(unwrap(run));
  const text = asked.text.trim();
  // The page this question was asked beside comes first, so it is source 1.
  const mine = asked.context.filter(isSource);
  const seen = new Set(mine.map((a) => a.source.url));
  const rest = pages.filter((a) => isSource(a) && !seen.has(a.source.url));
  try {
    const { startInquiry } = await import("./inquiry");
    await startInquiry({
      ...{ from: open.id, workspaceId: here.id, text, topic: aimOf(text) },
      items: [...talk, ...mine, ...(into ? [] : rest)].slice(0, MAX_ATTACHMENTS),
      who: { provider: using.id, model: chosenModel(), effort: chosenEffort() },
      ...(into ? { into: { ...into } } : {}),
    });
  } catch (cause) {
    if (!(cause instanceof AppError)) console.error(cause);
    setNotice(cause instanceof AppError ? cause.message : "That could not be started. Try again.");
  }
}

/** What is started, once everything about it is settled. */
export interface Brief {
  text: string;
  topic: string;
  original?: string;
  title?: string;
}
export interface Chosen extends Brief {
  kind: "research" | "build";
  parallel?: Brief;
  nextTitle?: string;
  nextOriginal?: string;
  beside?: boolean;
  items: ContextAttachment[];
  /** What to build when the research is written, or null. */
  next: string | null;
  /** The project it is built in. Null makes a new one with this name. */
  into: string | null;
  name: string;
}

const saidOf = (cause: unknown, otherwise: string) => {
  if (cause instanceof AppError) return cause.message;
  console.error(cause);
  return otherwise;
};

/** Who builds, with the model set for it. */
function whoBuilds(): Handoff["detail"]["who"] {
  const using = builder();
  const why = using ? whyNot(using, "build") : unready("build");
  if (!using || why) throw new AppError("unavailable", why ?? unready("build"));
  // Whoever was picked for this very message.
  if (draft().mode === "build") {
    return { provider: using.id, model: chosenModel(), effort: chosenEffort() };
  }
  const set = usual("build");
  const own = set.provider === using.id && using.models.some((m) => m.id === set.model);
  return { provider: using.id, model: own ? set.model : null, effort: null };
}

/** The project to build in. A new one goes where the person is, and needs nothing from them. */
async function placeFor(chosen: Chosen): Promise<string> {
  if (chosen.into) return chosen.into;
  const before = workspaces();
  const made = await call("project_new", { name: chosen.name });
  // Trying again after something went wrong goes on in the same one.
  chosen.into = made.id;
  setProjectChoice(made.id);
  await takeIn(made, before);
  setWorkspaces(await call("workspace_list"));
  const { refreshRail } = await import("../shell/rail");
  void refreshRail().catch(() => {});
  return made.id;
}

async function begin(
  from: string | null,
  chosen: Chosen,
  asks: Handoff["detail"]["who"] | null,
  helpers: boolean,
  picked: Handoff["detail"]["who"] | null = null,
  here = workspace()?.id,
  into: ReturnType<typeof goesOnIn> = undefined,
): Promise<string> {
  const { kind, text, topic, items, next } = chosen;
  const builds = kind === "build" || next !== null ? (picked ?? whoBuilds()) : null;
  if (kind === "build") {
    const { startBuild } = await import("./build");
    const workspaceId = placeFor(chosen);
    const who = builds as Handoff["detail"]["who"];
    return startBuild({
      from,
      workspaceId,
      text,
      topic,
      items,
      who,
      helpers,
      original: chosen.original,
      title: chosen.title,
      beside: chosen.beside,
    });
  }
  if (!asks) throw new AppError("unavailable", unready("ask"));
  // The research and the build that follows are of one project.
  const project = next === null ? null : await placeFor(chosen);
  const workspaceId = into?.workspaceId ?? project ?? here;
  if (!workspaceId) throw new AppError("not_found", "Open a project first.");
  const { startInquiry } = await import("./inquiry");
  return startInquiry({
    ...{
      from,
      workspaceId,
      text,
      topic,
      items,
      who: asks,
      original: chosen.original,
      title: chosen.title,
    },
    ...(into ? { into: { ...into } } : {}),
    ...(next !== null && project && builds
      ? {
          next: {
            text: next,
            title: chosen.nextTitle,
            original: chosen.nextOriginal,
            workspaceId: project,
            who: builds,
            helpers,
            startedId: null,
          },
        }
      : {}),
  });
}

/** What goes along with the message in the box: the conversation, and what is attached. */
function along(
  threadId: string,
  title: string,
  draft: ThreadDraft,
  said: AgentRun[] | null,
  on: boolean,
) {
  if (!said) return draft.attachments.slice(0, MAX_ATTACHMENTS);
  const left = new Set(draft.left);
  const included = said.filter((r) => !left.has(r.id));
  const { talk, pages } = cameBefore(threadId, title, included, draft.attachments, left);
  return [...talk, ...draft.attachments, ...(on ? [] : pages)].slice(0, MAX_ATTACHMENTS);
}
/** Null when the conversation stays out of it. */
const talkNow = (): AgentRun[] | null =>
  usesTalk() || (handing()?.kind === "research" && goesOnIn())
    ? runs().map((r) => structuredClone(unwrap(r)))
    : null;

/** What Send would start now. */
function chosenNow(threadId: string, sent: ThreadDraft, talk: AgentRun[] | null): Chosen | null {
  const wish = handing();
  if (!wish) return null;
  const title = conversation.open?.thread.title ?? "";
  const text = wish.parallel?.research ?? wish.beforeNext ?? sent.text.trim();
  const on = wish.kind === "research" && !!goesOnIn();
  const items = along(threadId, title, sent, talk, on);
  const next = buildsNext();
  return {
    ...{ kind: wish.kind, text, topic: wish.topic, items, next },
    ...(wish.parallel
      ? { parallel: { text: wish.parallel.build, topic: wish.parallel.buildTopic } }
      : {}),
    into: buildsIn()?.id ?? null,
    name: newName(
      wish.parallel?.build ?? next ?? text,
      items.find((i) => !i.id.startsWith("talk:"))?.title ?? title,
    ),
  };
}

/** Editing a brief never sends it through the writer a second time. */
export function lookOver(): void {
  const now = chosenNow(threadIdNow(), structuredClone(unwrap(draft())), talkNow());
  if (!now) return;
  setLooking({ ...now, writing: preparePrompts(now), inConversation: true, start: handOver });
}

/** Opens the same sheet for something that is not a message, such as a research or a page. */
export function buildFrom(
  items: ContextAttachment[],
  from: string | null = conversation.open?.thread.id ?? null,
): void {
  const about = items[0]?.title.replace(/^(?:Conversation|Brief): /, "") ?? "";
  const what = /\?$/.test(about) ? `the answer to “${about}”` : `“${about}”`;
  setLooking({
    ...{ kind: "build", text: about ? `Build what ${what} describes.` : "", topic: about },
    ...{ items, next: null, into: buildsIn()?.id ?? null, name: newName("", about) },
    start: async (chosen) => {
      const id = await begin(from, chosen, whoAsks(), false);
      const item = handoffOf(id);
      if (item) shell().openHandoff(item);
      return true;
    },
  });
}
/** The same for a whole conversation, for the Build service, which has conversations of its own. */
export async function buildFromTalk(talk: { id: string; workspaceId: string }): Promise<void> {
  const here = conversation.open?.thread.id === talk.id ? conversation.open : null;
  const { thread, runs: said } =
    here ?? (await call("thread_open", { workspaceId: talk.workspaceId, threadId: talk.id }));
  const all = structuredClone(unwrap(said));
  await Promise.all(from(thread.id).map((h) => loadWritten(h).catch(() => {})));
  const { talk: along, pages } = cameBefore(thread.id, thread.title, all, [], []);
  buildFrom([...along, ...pages], thread.id);
}
const whoAsks = (): Handoff["detail"]["who"] | null => {
  const using = chosenProvider();
  return using && whyNot(using, "ask") === null
    ? { provider: using.id, model: chosenModel(), effort: chosenEffort() }
    : null;
};

/**
 * Starts what the message asks for, as it stands or as it was changed in the sheet. Returns
 * false when it did not start, and throws for the sheet. The message is back in its box then.
 */
export async function handOver(changed?: Chosen): Promise<boolean> {
  // The sheet can be sent while Nagi still looks who is here.
  if (!providers()) {
    const written = () =>
      JSON.stringify([threadIdNow(), workspace()?.id, draft().mode, draft().text, handing()?.kind]);
    const before = written();
    await loadProviders().catch(() => {});
    if (written() !== before) {
      const why = "Your message changed meanwhile. Look at it and send it again.";
      if (changed) throw new AppError("invalid", why);
      setNotice(why);
      return false;
    }
  }
  if (!handing() || !workspace()) return false;
  const asks = whoAsks();
  const here = workspace()?.id;
  const into = goesOnIn();
  const using = builder();
  setNotice(null);
  const planned = changed ?? chosenNow(threadIdNow(), structuredClone(unwrap(draft())), talkNow());
  if (!planned) return false;
  // The box forgets who was picked for a build once the message has left it.
  let picked: Handoff["detail"]["who"] | null = null;
  try {
    if (planned.kind === "build" || planned.parallel || planned.next) picked = whoBuilds();
  } catch (cause) {
    if (changed) throw cause;
    setNotice(saidOf(cause, "That could not be started. Try again."));
    return false;
  }
  const write = changed ? null : preparePrompts(planned);
  const sent = await takeMessage().catch((cause) => {
    if (changed) throw cause;
    setNotice(saidOf(cause, "The conversation could not be saved. Try again."));
    return null;
  });
  if (!sent) return false;
  const { threadId, draft: message } = sent;
  // One that can only build would leave the next question here without an answer.
  if (picked && using && !canUse(using, "ask") && conversation.open?.thread.id === threadId) {
    patchDraft({ provider: null, model: null, effort: null, fast: null });
  }
  let back = message;
  let partial = false;
  try {
    if (!runs().length && conversation.open?.thread.id === threadId) {
      // Without a message of its own it would have no name in the list.
      const named = firstLine(message.text, 60);
      void call("thread_rename", { threadId, title: named })
        .then(filed)
        .catch(() => {});
      void refreshList().catch(() => {});
    }
    const cards = write && writingCards(threadId, planned, asks, picked);
    const ready = write ? await write(cards) : planned;
    const stopped = cards?.finish() ?? new Set<string>();
    const jobs: Chosen[] = [];
    if (!stopped.has(ready.kind)) jobs.push(ready);
    if (ready.parallel && !stopped.has("build")) {
      jobs.push({
        ...ready,
        ...ready.parallel,
        title: ready.parallel.title,
        original: ready.parallel.original,
        kind: "build",
        parallel: undefined,
        beside: jobs.length > 0,
      });
    }
    const results = await Promise.allSettled(
      jobs.map((job) =>
        begin(
          threadId,
          job,
          asks,
          message.helpers && using?.helpersReason === null,
          picked,
          here,
          into,
        ),
      ),
    );
    const failed = results.findIndex((r) => r.status === "rejected");
    const result = results[failed];
    if (result?.status === "rejected") {
      // Retrying must never duplicate the sibling that already started or was stopped.
      const job = jobs[failed];
      if (job && ready.parallel && results.filter((r) => r.status === "rejected").length === 1) {
        partial = true;
        back = { ...message, text: job.original ?? job.text };
      }
      throw result.reason;
    }
    return true;
  } catch (cause) {
    returnMessage(threadId, back);
    // The sheet is still open with what was changed in it, and says it there.
    const why = saidOf(cause, "That could not be started. Try again.");
    const { wayTo } = await import("./service");
    const way = using && wayTo(cause, using.id);
    // They have gone on to something else since. The conversation on screen is not the one it was.
    if (conversation.open?.thread.id !== threadId) {
      showToast(`${why} Your message is back in the conversation you wrote it in.`, {
        error: true,
        ...(way ? { action: way } : {}),
      });
      return false;
    }
    if (changed && !partial) throw cause;
    setNotice(why, false, way ? [way] : []);
    return false;
  }
}
const threadIdNow = () => conversation.open?.thread.id ?? "";

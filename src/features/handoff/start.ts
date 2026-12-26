/** Takes a message from the conversation and starts the research or the build it asks for. */
import { unwrap } from "solid-js/store";
import { session, workspace } from "../../lib/app-state";
import type { AgentRun, ContextAttachment, PageSource } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { toNote } from "../conversation/citations";
import { builder, buildsIn, handing, usesTalk } from "../conversation/handing";
import {
  chosenEffort,
  chosenModel,
  chosenProvider,
  conversation,
  filed,
  refreshList,
  returnMessage,
  runs,
  setNotice,
  takeMessage,
  usual,
  whyNot,
} from "../conversation/state";
import { contextKey, isSource, replyText } from "../conversation/turn";
import { firstLine } from "../conversation/words";
import { MAX_ATTACHMENTS } from "../notebook/limits";
import { aimOf } from "../research/aim";
import { current } from "../research/state";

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

/** The conversation, and the pages it was given, each once and as it was read last. */
function cameBefore(
  threadId: string,
  title: string,
  said: AgentRun[],
  own: ContextAttachment[],
  left: Iterable<string>,
): { note: ContextAttachment | null; pages: ContextAttachment[] } {
  const known = new Set([...left, ...own.map(contextKey)]);
  const urls = new Set(own.filter(isSource).map((a) => a.source.url));
  const pages = said
    .flatMap((r) => r.context)
    .filter(isSource)
    .reverse()
    .filter((a) => !known.has(contextKey(a)) && !urls.has(a.source.url) && urls.add(a.source.url));
  return { note: talkNote(threadId, title, said), pages };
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
  const { note, pages } = cameBefore(open.id, open.title, said, [], []);
  const text = run.text.trim();
  try {
    const { startInquiry } = await import("./inquiry");
    await startInquiry({
      ...{ from: open.id, workspaceId: here.id, text, topic: aimOf(text) },
      items: [...(note ? [note] : []), ...(into ? [] : pages)].slice(0, MAX_ATTACHMENTS),
      who: { provider: using.id, model: chosenModel(), effort: chosenEffort() },
      ...(into ? { into: { ...into } } : {}),
    });
  } catch (cause) {
    if (!(cause instanceof AppError)) console.error(cause);
    setNotice(cause instanceof AppError ? cause.message : "That could not be started. Try again.");
  }
}

/** Returns false when it did not start. The message is back in its box then. */
export async function handOver(): Promise<boolean> {
  const wish = handing();
  const here = workspace();
  if (!wish || !here) return false;
  const building = wish.kind === "build";
  const using = building ? builder() : chosenProvider();
  const target = building ? buildsIn() : here;
  if (!using || !target) return false;
  const set = usual("build");
  const model = !building
    ? chosenModel()
    : set.provider === using.id && using.models.some((m) => m.id === set.model)
      ? set.model
      : null;
  const who = { provider: using.id, model, effort: building ? null : chosenEffort() };
  const into = building ? undefined : goesOnIn();
  const talk = usesTalk() || into ? runs().map((r) => structuredClone(unwrap(r))) : [];
  const title = conversation.open?.thread.title ?? "";
  setNotice(null);
  const sent = await takeMessage().catch((cause) => {
    setNotice(
      cause instanceof AppError ? cause.message : "The conversation could not be saved. Try again.",
    );
    return null;
  });
  if (!sent) return false;
  const { threadId, draft } = sent;
  const left = new Set(draft.left);
  const included = talk.filter((r) => !left.has(r.id));
  const { note, pages } = cameBefore(threadId, title, included, draft.attachments, left);
  const before = into ? [] : pages;
  const items = [...(note ? [note] : []), ...draft.attachments, ...before].slice(
    0,
    MAX_ATTACHMENTS,
  );
  try {
    if (!runs().length && conversation.open?.thread.id === threadId) {
      // Without a message of its own it would have no name in the list.
      const named = firstLine(draft.text, 60);
      await call("thread_rename", { threadId, title: named })
        .then(filed)
        .catch(() => {});
      void refreshList().catch(() => {});
    }
    const request = {
      ...{ from: threadId, workspaceId: target.id, text: draft.text.trim() },
      ...{ topic: wish.topic, items, who },
    };
    if (building) {
      const { startBuild } = await import("./build");
      const helpers = draft.helpers && using.helpersReason === null;
      await startBuild({ ...request, helpers });
    } else {
      const { startInquiry } = await import("./inquiry");
      await startInquiry({ ...request, ...(into ? { into: { ...into } } : {}) });
    }
    return true;
  } catch (cause) {
    if (!(cause instanceof AppError)) console.error(cause);
    returnMessage(threadId, draft);
    setNotice(cause instanceof AppError ? cause.message : "That could not be started. Try again.");
    return false;
  }
}

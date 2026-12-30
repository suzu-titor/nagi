/**
 * A build that was started from a conversation. It gets a conversation of its own in Build and
 * works like any other there: in its own copy, asking before it does things, until the person
 * has looked at the changes.
 */
import type { Handoff } from "../../lib/commands/handoffs";
import type { ContextAttachment } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { askMain, isMain } from "../../lib/windows";
import { showToast } from "../../ui";
import { inWords } from "../conversation/message";
import { emptyDraft, setNotice } from "../conversation/state";
import { nextTurn } from "../conversation/turn";
import { nameOfBuild } from "../conversation/wish";
import { firstLine } from "../conversation/words";
import { newBuild, stopThread } from "../t3";
import { besideResearch, labeled, pageMeant, wordsAbout } from "./plan";
import { ended } from "./run";
import { startInService } from "./service";
import { addHandoff, handoffOf, update } from "./state";

export interface Request {
  from: string | null;
  /** The project it is built in. */
  workspaceId: string;
  text: string;
  title?: string;
  original?: string;
  beside?: boolean;
  topic: string;
  items: ContextAttachment[];
  who: Handoff["detail"]["who"];
  helpers: boolean;
}

export const promptFor = (
  text: string,
  more: boolean,
  page: { title: string; url: string; label?: string } | null = null,
) =>
  more
    ? `${text}

---
The user wrote this while browsing in Nagi, and it started this build. What it refers to, such as a page or a conversation, is in the blocks below. Work out from them what to build, and build it in this project. If they leave open what is wanted, say what you need to know instead of guessing.${page ? `\n${wordsAbout(page)}` : ""}`
    : text;

/** A new project may still be preparing its first commit. Only its id crosses windows. */
export type Starting = Omit<Request, "workspaceId"> & { workspaceId: string | Promise<string> };

export async function startBuild(r: Starting): Promise<string> {
  if (!isMain()) return askMain("startBuild", { ...r, workspaceId: await r.workspaceId });
  const about = r.items[0]?.title.replace(/^Conversation: /, "");
  const named = firstLine(r.topic) || nameOfBuild(r.text) || about || firstLine(r.text);
  const title = r.title ?? named.charAt(0).toUpperCase() + named.slice(1);
  if (newBuild()) return startInService(r, title);
  const workspaceId = await r.workspaceId;
  const next = nextTurn([], {
    ...{ ...emptyDraft(), mode: "build", withReading: true, attachments: r.items },
    text:
      promptFor(r.text, r.items.length > 0, labeled(r.items, pageMeant(r.text, r.items))) +
      (r.beside ? `\n\n${besideResearch}` : ""),
  });
  if (next.problem) throw new AppError("invalid", next.problem);
  const thread = await call("thread_create", { workspaceId, origin: "build" });
  try {
    await call("thread_set_place", { threadId: thread.id, place: { kind: "copy" } });
    await call("thread_rename", { threadId: thread.id, title });
    const runId = await call("agent_start", {
      ...{ threadId: thread.id, ...r.who, text: r.text, prompt: next.prompt },
      ...{ context: structuredClone(next.context), earlier: [], continueRunId: null },
      ...{ helpers: r.helpers, helpersAtOnce: null, permission: null },
    });
    // What is written there next goes on building, with the same agent.
    const draft = { ...emptyDraft(), ...r.who, mode: "build" as const, helpers: r.helpers };
    await call("thread_save_draft", { threadId: thread.id, draft }).catch(() => {});
    const id = crypto.randomUUID();
    await addHandoff({
      ...{ id, kind: "build", fromThreadId: r.from, workspaceId, threadId: thread.id },
      ...{ researchId: null, text: r.text, state: "working", createdAt: Date.now() },
      detail: {
        ...{
          title,
          original: r.original,
          step: "work",
          runId,
          who: r.who,
          searches: [],
          engine: null,
        },
        ...{ pages: [], needs: null, noteId: null, problem: null },
      },
    }).catch(() => {
      // agent_start already committed the work. Returning the draft could start it twice.
      setNotice(
        "The build started, but its progress could not be saved here. Open Build to follow it.",
      );
    });
    if (handoffOf(id)) void follow(id);
    return id;
  } catch (cause) {
    // Refused while it runs, which is right: then it is there to be seen in Build.
    await call("thread_delete", { threadId: thread.id }).catch(() => {});
    throw cause;
  }
}

/** Keeps an eye on it until it ends. */
export async function follow(id: string): Promise<void> {
  const item = handoffOf(id);
  if (!item?.detail.runId || !item.threadId) return;
  const { workspaceId, threadId } = item;
  try {
    const run = await ended({ workspaceId, threadId }, item.detail.runId, (state) => {
      const needs = state === "waiting" ? "answer" : null;
      if (handoffOf(id)?.detail.needs === needs) return;
      update(id, (detail) => {
        detail.needs = needs;
      });
    });
    update(id, (detail, h) => {
      h.state = run.state === "done" ? "done" : run.state === "failed" ? "failed" : "stopped";
      detail.needs = run.state === "done" && run.review === "open" ? "review" : null;
      detail.problem = run.message;
    });
  } catch {
    update(id, (_, h) => {
      h.state = "stopped";
    });
  }
}

export function stopBuild(id: string): void {
  const { runId, serviceId } = handoffOf(id)?.detail ?? {};
  if (serviceId) {
    void stopThread(serviceId).then(
      () =>
        update(id, (detail, h) => {
          h.state = "stopped";
          detail.needs = null;
        }),
      (cause) => showToast(inWords(cause), { error: true }),
    );
  }
  if (runId) void call("agent_cancel", { runId }).catch(() => {});
}

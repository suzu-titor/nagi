/** Made-up side chats, which answer after a moment. Development only. */

import { emit } from "@tauri-apps/api/event";
import { emptyDraft } from "../features/conversation/state";
import type { AgentRun, Thread, ThreadContent } from "../lib/contracts";
import type { Handlers } from "./mock-tools";

const ANSWER =
  "The clamp keeps a height between the two limits, so a storm surge above the chart is drawn at its upper edge.\n\nIt sits in `src/math.ts` because both the chart and the table read it. Nothing else calls it yet.";

export function besideHandlers(base: Handlers): Handlers {
  const sides = new Map<string, ThreadContent>();
  let made = 0;
  const of = (main: string) => [...sides.values()].filter((c) => c.thread.sideOf === main);
  return {
    side_list: ({ threadId }) =>
      of(threadId)
        .map((c) => c.thread)
        .reverse(),
    side_create: ({ threadId }) => {
      const unused = of(threadId).find((c) => !c.runs.length);
      if (unused) return unused.thread;
      made += 1;
      const thread: Thread = {
        ...{ id: `side-${made}`, workspaceId: "", title: "New conversation", temporary: false },
        ...{ parentThreadId: null, parentRunId: null, sideOf: threadId, origin: "build" as const },
        ...{ createdAt: Date.now(), updatedAt: Date.now() },
      };
      sides.set(thread.id, {
        ...{ thread, draft: emptyDraft(), runs: [], helpers: [] },
        ...{ broughtFrom: null, copiedFrom: null },
      });
      return thread;
    },
    thread_open: (args) => {
      const own = sides.get(args.threadId);
      return own ? structuredClone(own) : (base.thread_open?.(args) as ThreadContent);
    },
    thread_delete: (args) => {
      if (sides.delete(args.threadId)) return null;
      return base.thread_delete?.(args) ?? null;
    },
    ask_start: (args) => {
      const own = sides.get(args.threadId);
      if (!own) return base.ask_start?.(args) as string;
      const id = `side-run-${own.runs.length + 1}-${own.thread.id}`;
      const run: AgentRun = {
        ...{ id, threadId: own.thread.id, workspaceId: "", mode: "ask", provider: args.provider },
        ...{ model: args.model, effort: null, text: args.text, context: args.context },
        ...{ earlier: args.earlier, target: null, state: "running", message: null },
        ...{ transcript: [], approvals: [], permission: null, seq: 0, review: "none" },
        ...{ reported: false, acceptedPaths: [], queuedAt: Date.now(), startedAt: Date.now() },
        endedAt: null,
      };
      if (!own.runs.length)
        own.thread = { ...own.thread, title: args.text.split("\n").at(-1) ?? "" };
      own.runs = [...own.runs, run];
      const say = (text: string) => {
        run.transcript = [{ kind: "text", text }];
        run.seq += 1;
        const at = { runId: id, threadId: own.thread.id, at: Date.now(), seq: run.seq };
        void emit("agent:event", { ...at, kind: "text", text });
      };
      setTimeout(() => say(ANSWER), 700);
      setTimeout(() => {
        Object.assign(run, { state: "done", endedAt: Date.now(), seq: run.seq + 1 });
        const at = { runId: id, threadId: own.thread.id, at: Date.now(), seq: run.seq };
        void emit("agent:event", { ...at, kind: "state", state: "done", message: null });
      }, 1100);
      return id;
    },
  };
}

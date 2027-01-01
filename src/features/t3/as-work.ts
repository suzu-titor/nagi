/** What Build's own service has going, told the way Nagi tells of every other conversation. */
import type { T3Thread, T3ThreadState } from "../../lib/commands/t3";
import type { OpenQuestion, ThreadSummary } from "../../lib/contracts";
import { listThreads, newBuild } from "./state";

const STATE: Record<T3ThreadState, ThreadSummary["state"]> = {
  idle: null,
  working: "running",
  permission: "waiting",
  question: "done",
  failed: "failed",
  done: "done",
};

export function asWork(t: T3Thread): ThreadSummary {
  const asks = t.state === "question";
  return {
    id: t.id,
    workspaceId: t.workspaceId ?? "",
    title: t.title,
    temporary: false,
    parentThreadId: null,
    parentRunId: null,
    origin: "build",
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    state: STATE[t.state],
    needsAnswer: t.state === "permission",
    helpersActive: 0,
    reviewOpen: false,
    asks,
    activeAt: t.updatedAt,
    pinned: false,
    settled: t.settled,
    archived: false,
    // Its agent stands still until it has an answer, whether the question was read or not.
    unread: asks || (t.unread && !t.settled),
    mode: "build",
    provider: null,
    model: null,
    branch: null,
    helpers: 0,
  };
}

/** A project that is off Nagi's list takes its conversations along, but for work that still runs. */
const listed = () => listThreads().filter((t) => t.workspaceId !== null || t.state === "working");

/** Empty in copies of Nagi with the earlier Build, whose conversations are in the store. */
export const buildWork = (): ThreadSummary[] => (newBuild() ? listed().map(asWork) : []);
/** What waits there for the person, as everything else that waits is told. */
export const buildAsks = (): OpenQuestion[] =>
  !newBuild()
    ? []
    : listed().flatMap((t) =>
        (t.asks ?? []).map((ask) => ({
          ...{ requestId: ask.requestId, askedAt: ask.askedAt, name: ask.name, detail: ask.detail },
          ...{ runId: t.id, threadId: t.id, workspaceId: t.workspaceId ?? "", title: t.title },
          ...{ helper: null, service: ask },
        })),
      );
/** Whether a conversation is one of the service's, which only Build itself can show. */
export const isInBuild = (threadId: string): boolean =>
  newBuild() && listThreads().some((t) => t.id === threadId);

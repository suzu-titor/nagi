/** The conversations that were given the same task, and what each made of it. */
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import type { JobResult } from "../../lib/commands/beside";
import type { ThreadSummary } from "../../lib/contracts";
import { call, on as hear } from "../../lib/ipc";
import { showToast } from "../../ui";
import { conversation, openThread, refreshList, threadId } from "../conversation/state";
import { isActive } from "../conversation/turn";
import { refreshRail } from "../shell/rail";

const AGAIN = 400;
const STOPS = 20_000;

/** In the order they were made, this one included. Empty when it stands alone. */
export const siblings = (): ThreadSummary[] => {
  const job = conversation.open?.thread.job;
  if (!job) return [];
  const all = conversation.list.filter((t) => t.job === job && !t.archived);
  return all.length > 1 ? all.sort((a, b) => a.createdAt - b.createdAt) : [];
};

export const [comparing, setComparing] = createSignal(false);

/** What they made so far, for as long as its owner is there. */
export function useResults(id: string) {
  const [results, setResults] = createSignal<JobResult[] | null>(null);
  const [problem, setProblem] = createSignal<unknown>(null);
  let asked = 0;
  const load = async () => {
    asked += 1;
    const mine = asked;
    try {
      const now = await call("job_results", { threadId: id });
      if (mine === asked) setResults(now);
      setProblem(null);
    } catch (e) {
      if (mine === asked) setProblem(e);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), AGAIN);
  };
  onMount(() => {
    void load();
    const ends = [hear("thread:changed", soon), hear("work:changed", soon)];
    onCleanup(() => {
      clearTimeout(timer);
      for (const end of ends) void end.then((stop) => stop());
    });
  });
  // The list knows when one of them begins, asks or ends.
  createEffect(
    on(
      () =>
        siblings()
          .map((t) => t.state)
          .join(),
      soon,
      {
        defer: true,
      },
    ),
  );
  return { results, problem, load };
}

export const works = (r: Pick<JobResult, "state">) => r.state !== null && isActive(r.state);

/** Ends what the others still do, and waits until it has. */
async function stopAll(list: JobResult[]): Promise<void> {
  const busy = list.filter((r) => works(r) && r.runId);
  await Promise.all(busy.map((r) => call("agent_cancel", { runId: r.runId as string })));
  const until = Date.now() + STOPS;
  const ids = busy.map((r) => r.thread.id);
  while (ids.length && Date.now() < until) {
    await refreshList();
    const still = conversation.list.some((t) => ids.includes(t.id) && t.state && isActive(t.state));
    if (!still) return;
    await new Promise((done) => setTimeout(done, 150));
  }
}

/** Goes on with one of them. With `tidy` the others are put away. */
export async function goOnWith(one: JobResult, all: JobResult[], tidy: boolean): Promise<void> {
  const id = one.thread.id;
  if (tidy) await stopAll(all.filter((r) => r.thread.id !== id));
  const { stayed } = await call("job_choose", { threadId: id, tidy });
  setComparing(false);
  await Promise.all([refreshRail(), refreshList()]).catch(() => {});
  await openThread(id);
  if (stayed.length) showToast(stayed.join(" "), { error: true });
  else if (tidy) showToast("The others are in the archive");
}

/** Shows another one in place of the open one. */
export const goTo = (id: string) => {
  setComparing(false);
  if (id !== threadId()) void openThread(id).catch(() => {});
};

import type { Handoff, HandoffKind } from "../../lib/commands/handoffs";
import { call } from "../../lib/ipc";
import { chosenProvider, draft, runs } from "../conversation/state";
import { firstLine } from "../conversation/words";
import { addressesIn } from "./plan";
import type { Brief, Chosen } from "./start";
import { handoffs, setHandoffs } from "./state";

/** Capture only the person's messages before the draft is cleared. Each quick
 * request sees a single task. No page body, note content or reply crosses IPC. */
export function preparePrompts(plan: Chosen) {
  const provider = chosenProvider()?.id;
  const left = new Set(draft().left);
  const earlier = runs()
    .filter((r) => r.provider === provider && !left.has(r.id))
    .slice(-6)
    .reverse()
    .map((r) => r.text.slice(0, 600));
  const titles = plan.items.slice(0, 16).map((i) => i.title.slice(0, 120));
  async function write(kind: HandoffKind, part: Brief, stop?: Promise<null>): Promise<Brief> {
    const words = part.text;
    if (!provider || navigator.onLine === false) return part;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        ...(stop ? [stop] : []),
        call("agent_prompts", { provider, kind, words, earlier, titles }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 20_000);
        }),
      ]);
      if (answer?.kind !== kind || !answer.title.trim() || !answer.prompt.trim()) return part;
      // Research opens addresses in the question. Only the person can change that list.
      if (
        kind === "research" &&
        JSON.stringify(addressesIn(words)) !== JSON.stringify(addressesIn(answer.prompt))
      )
        return part;
      return { text: answer.prompt, topic: part.topic, original: words, title: answer.title };
    } catch {
      return part;
    } finally {
      clearTimeout(timer);
    }
  }
  return async (cards?: ReturnType<typeof writingCards> | null): Promise<Chosen> => {
    const build = plan.parallel ?? (plan.next ? { text: plan.next, topic: "" } : null);
    const [first, second] = await Promise.all([
      write(plan.kind, plan, cards?.cancelled.get(plan.kind)),
      build && write("build", build, cards?.cancelled.get(plan.parallel ? "build" : plan.kind)),
    ]);
    return {
      ...plan,
      ...first,
      ...(second && plan.parallel ? { parallel: second } : {}),
      ...(second && plan.next
        ? { next: second.text, nextTitle: second.title, nextOriginal: second.original }
        : {}),
    };
  };
}

const pending = new Map<string, () => void>();
export function stopWriting(id: string) {
  pending.get(id)?.();
}

/** These cards have no destination yet, so they stay local and cannot be resumed. */
export function writingCards(
  fromThreadId: string,
  plan: Chosen,
  asks: Handoff["detail"]["who"] | null,
  builds: Handoff["detail"]["who"] | null,
) {
  const stopped = new Set<HandoffKind>();
  const ids = new Set<string>();
  const cancelled = new Map<HandoffKind, Promise<null>>();
  function add(kind: HandoffKind, part: Brief) {
    const who = kind === "build" ? builds : asks;
    if (!who) return;
    const id = crypto.randomUUID();
    ids.add(id);
    cancelled.set(
      kind,
      new Promise((resolve) => {
        pending.set(id, () => {
          stopped.add(kind);
          setHandoffs((all) => all.filter((h) => h.id !== id));
          resolve(null);
        });
      }),
    );
    setHandoffs(handoffs.length, {
      id,
      kind,
      fromThreadId,
      workspaceId: "",
      threadId: null,
      researchId: null,
      text: part.text,
      state: "working",
      createdAt: Date.now(),
      detail: {
        writing: true,
        title: firstLine(part.topic || part.text),
        who,
        step: kind === "build" ? "work" : "plan",
        runId: null,
        searches: [],
        engine: null,
        pages: [],
        needs: null,
        noteId: null,
        problem: null,
      },
    });
  }
  add(plan.kind, plan);
  if (plan.parallel) add("build", plan.parallel);
  return {
    cancelled,
    finish() {
      for (const id of ids) pending.delete(id);
      setHandoffs((all) => all.filter((h) => !ids.has(h.id)));
      return stopped;
    },
  };
}

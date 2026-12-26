/** Bringing bookmarks and history over, kept while the person goes back and forth. */
import { createSignal, onMount } from "solid-js";
import type { BringSource, Brought } from "../../lib/commands/system";
import { AppError, call } from "../../lib/ipc";
import { likely } from "./model";

export function createBring() {
  const [sources, setSources] = createSignal<BringSource[] | null>(null);
  const [chosen, setChosen] = createSignal<string[]>([]);
  const [what, setWhat] = createSignal({ bookmarks: true, history: true });
  const [busy, setBusy] = createSignal(false);
  const [brought, setBrought] = createSignal<Brought | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);

  onMount(() => {
    void call("bring_sources")
      .catch(() => [])
      .then((found) => {
        setSources(found);
        setChosen(likely(found));
      });
  });

  const work = async (run: () => Promise<Brought | null>) => {
    if (busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      const done = await run();
      if (done) setBrought(done);
    } catch (cause) {
      setProblem(cause instanceof AppError ? cause.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  /** Another choice is another thing to bring. */
  const changed = () => {
    setBrought(null);
    setProblem(null);
  };
  return {
    sources,
    chosen,
    what,
    busy,
    brought,
    problem,
    ready: () => chosen().length > 0 && (what().bookmarks || what().history),
    choose: (id: string, on: boolean) => {
      changed();
      setChosen((now) => (on ? [...now, id] : now.filter((c) => c !== id)));
    },
    want: (patch: Partial<ReturnType<typeof what>>) => {
      changed();
      setWhat((now) => ({ ...now, ...patch }));
    },
    take: () => work(() => call("bring_take", { sources: chosen(), what: what() })),
    file: () => work(() => call("bring_file")),
  };
}
export type Bring = ReturnType<typeof createBring>;

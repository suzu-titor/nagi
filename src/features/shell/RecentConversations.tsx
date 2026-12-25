import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Origin, ThreadSummary } from "../../lib/contracts";
import { Icon } from "../../ui";
import { conversation, openThread, threadId } from "../conversation";
import { attempt } from "./data";
import { layoutOf } from "./layouts";
import { useRail, useWritten } from "./rail";
import { ThreadRow } from "./ThreadRow";
import { useThreadActions } from "./thread-actions";
import { arrange, threadState } from "./threads";
import "./talks.css";

const LIMIT = 6;

/**
 * The latest conversations of one mode in the open project, those from before modes had their
 * own at the end. With `full` there is a search, which looks everywhere, and a way to the
 * list of all conversations.
 */
export function RecentConversations(props: {
  origin: Origin;
  limit?: number;
  full?: { onAll: () => void };
  /** Runs once a conversation was chosen. */
  onOpen?: () => void;
}): JSX.Element {
  let root!: HTMLDivElement;
  const now = useRail();
  const [search, setSearch] = createSignal("");
  const written = useWritten(search);
  const searching = () => search().trim() !== "";
  const limit = () => props.limit ?? LIMIT;
  const state = (t: ThreadSummary) => threadState(t, conversation.open);

  const found = createMemo(() => {
    const project = workspace();
    if (!project) return { own: [], earlier: [] };
    const all = arrange(conversation.list, [project], {
      ...{ filter: props.origin, mode: props.origin, search: search(), written: written(), state },
    });
    const own = all.groups.flatMap((g) => g.threads);
    if (searching())
      return { own: [...own, ...all.settled, ...all.archived], earlier: all.earlier };
    // The one on screen is always there, so it is clear where the person is.
    const first = (list: ThreadSummary[], most: number) =>
      list.filter((t, i) => i < most || t.id === threadId());
    const shown = first(own, limit());
    return { own: shown, earlier: first(all.earlier, Math.max(2, limit() - shown.length)) };
  });
  const rows = () => [...found().own, ...found().earlier];

  const actions = useThreadActions({
    root: () => root,
    rows,
    empty: () => root.querySelector<HTMLElement>("input"),
  });
  const [last, setLast] = createSignal<string | null>(null);
  createEffect(on(threadId, (id) => setLast(id), { defer: true }));
  const stop = () => {
    const ids = rows().map((t) => t.id);
    return [last(), threadId()].find((id) => id !== null && ids.includes(id)) ?? ids[0];
  };
  const walk = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey) return;
    const stops = [...root.querySelectorAll<HTMLElement>("input, [data-nav]")];
    const at = stops.indexOf(e.target as HTMLElement);
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (at < 0 || !by) return;
    e.preventDefault();
    stops[Math.min(Math.max(at + by, 0), stops.length - 1)]?.focus();
  };
  const open = (t: ThreadSummary) => {
    void attempt("Couldn't open that conversation", async () => {
      await openThread(t.id);
      props.onOpen?.();
    });
  };

  const List = (list: { label: string; threads: ThreadSummary[] }) => (
    <ul class="bw-threads" aria-label={list.label}>
      <For each={list.threads}>
        {(t) => (
          <ThreadRow
            thread={t}
            state={state(t)}
            now={now()}
            current={t.id === threadId()}
            reachable={stop() === t.id}
            small
            from={searching() || t.origin !== props.origin ? t.origin : null}
            renaming={actions.renaming() === t.id}
            onRenamed={(title) => actions.renamed(t, title)}
            action={null}
            onOpen={() => open(t)}
            onMenu={(at) => actions.menu(at, t)}
            onKey={(e) => actions.key(e, t)}
            onFocus={() => setLast(t.id)}
          />
        )}
      </For>
    </ul>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears the arrow keys from the rows inside
    <div ref={root} class="tk-recent" onKeyDown={walk}>
      <Show when={props.full}>
        <div class="bw-find">
          <Icon name="search" size={14} />
          <input
            type="text"
            aria-label="Search all conversations"
            placeholder="Search all conversations"
            value={search()}
            onInput={(e) => setSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !search()) return;
              e.preventDefault();
              e.stopPropagation();
              setSearch("");
            }}
          />
        </div>
      </Show>
      <div class="tk-rows">
        <Show when={found().own.length > 0}>
          <List
            label={
              searching() ? "Found" : `Recent conversations in ${layoutOf(props.origin).label}`
            }
            threads={found().own}
          />
        </Show>
        <Show when={found().earlier.length > 0}>
          <h3 title="From before Browse, Research and Build had lists of their own">Earlier</h3>
          <List label="Earlier conversations" threads={found().earlier} />
        </Show>
        <Show when={rows().length === 0}>
          <p class="sb-empty" role="status">
            {searching()
              ? "Nothing matches."
              : `Nothing asked in ${layoutOf(props.origin).label} yet.`}
          </p>
        </Show>
      </div>
      <Show when={props.full}>
        {(full) => (
          <button type="button" class="tk-all" data-nav="all" onClick={() => full().onAll()}>
            All conversations
            <Icon name="right" size={12} />
          </button>
        )}
      </Show>
      <actions.Confirm />
    </div>
  );
}

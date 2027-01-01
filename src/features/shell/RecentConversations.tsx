import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { Origin, ThreadSummary } from "../../lib/contracts";
import { appear, Icon } from "../../ui";
import { conversation, openThread, threadId } from "../conversation";
import { attempt } from "./data";
import { LAYOUTS, layoutOf } from "./layouts";
import { useRail, useWritten } from "./rail";
import { ThreadRow } from "./ThreadRow";
import { useThreadActions } from "./thread-actions";
import { arrange, threadState } from "./threads";
import "./talks.css";

const LIMIT = 6;
/** So many rows at a time. Nobody reads more of them at once, and a search finds the others. */
const PART = 60;
const PINNED = "Pinned";

/** Under which heading of the history a day stands, as a calendar has it. */
export function dayOf(at: number, now: number): string {
  const day = new Date(now);
  const before = (days: number) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate() - days).getTime();
  if (at >= before(0)) return "Today";
  if (at >= before(1)) return "Yesterday";
  if (at >= before(7)) return "Last 7 days";
  return at >= before(30) ? "Last 30 days" : "Older";
}

/**
 * The latest conversations of one mode in the open project, those from before modes had their
 * own at the end. With `full` it is the whole history by day, with a search that looks in
 * every mode, and the other modes' conversations for who wants them.
 */
export function RecentConversations(props: {
  origin: Origin;
  limit?: number;
  full?: boolean;
  /** Runs once a conversation was chosen. */
  onOpen?: () => void;
}): JSX.Element {
  let root!: HTMLDivElement;
  const now = useRail();
  const [search, setSearch] = createSignal("");
  const written = useWritten(search);
  const searching = () => search().trim() !== "";
  const limit = () => props.limit ?? LIMIT;
  const [everyMode, setEveryMode] = createSignal(false);
  const [most, setMost] = createSignal(PART);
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

  /** Everything that was asked here, put away or not, the latest first. */
  const past = createMemo(() => {
    const project = workspace();
    if (!props.full || !project) return { list: [], others: [] };
    const all = arrange(conversation.list, [project], {
      ...{ filter: "all", mode: props.origin, search: "", state },
    });
    const list = [
      ...all.groups.flatMap((g) => g.threads),
      ...all.earlier,
      ...all.snoozed,
      ...all.settled,
    ].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.activeAt - a.activeAt);
    const isHere = (t: ThreadSummary) => t.origin === null || t.origin === props.origin;
    return {
      list: everyMode() ? list : list.filter(isHere),
      others: list.filter((t) => !isHere(t)),
    };
  });
  const history = () => !!props.full && !searching();
  const under = (t: ThreadSummary) => (t.pinned ? PINNED : dayOf(t.activeAt, now()));
  const part = createMemo(() => past().list.slice(0, most()));
  /** Words, so that a heading and its rows stay when only the time has moved on. */
  const days = () => [...new Set(part().map(under))];
  const rows = () => (history() ? part() : [...found().own, ...found().earlier]);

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

  /** The other modes that have some, as in "Research and Build". */
  const elsewhere = () =>
    LAYOUTS.filter((l) => past().others.some((t) => t.origin === l.value))
      .map((l) => l.label)
      .join(" and ");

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
            aria-label="Search all chats"
            placeholder="Search all chats"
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
        <Show when={history()}>
          <For each={days()}>
            {(day) => (
              <>
                <h3>{day}</h3>
                <List label={day} threads={part().filter((t) => under(t) === day)} />
              </>
            )}
          </For>
          <Show when={past().list.length > most()}>
            <button
              type="button"
              class="tk-all"
              data-nav="older"
              onClick={() => setMost((n) => n + PART)}
            >
              Show older
            </button>
          </Show>
        </Show>
        <Show when={!history() && found().own.length > 0}>
          <List
            label={
              searching() ? "Found" : `Recent conversations in ${layoutOf(props.origin).label}`
            }
            threads={found().own}
          />
        </Show>
        <Show when={!history() && found().earlier.length > 0}>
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
      <Show when={history() && past().others.length > 0}>
        <button
          type="button"
          class="tk-all"
          data-nav="all"
          onClick={() => {
            setEveryMode((v) => !v);
            requestAnimationFrame(() => appear(root.querySelectorAll(".tk-rows")));
          }}
        >
          {everyMode()
            ? `Only chats from ${layoutOf(props.origin).label}`
            : `Show ${past().others.length} more from ${elsewhere()}`}
        </button>
      </Show>
      <actions.Confirm />
    </div>
  );
}

/** The pages visited, newest first, with search and removal. */
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { HistoryEntry } from "../../lib/commands/system";
import { call } from "../../lib/ipc";
import { Button, IconButton } from "../../ui";
import { attempt } from "../shell/data";
import { siteName } from "../shell/sites";
import { ClearData } from "./ClearData";

const PAGE = 100;

const clock = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "Today", "Yesterday", or the date in words. */
function day(time: number, now = Date.now()): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (time >= midnight) return "Today";
  if (time >= new Date(midnight - 1).setHours(0, 0, 0, 0)) return "Yesterday";
  const date = new Date(time);
  return date.toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
  });
}

export function History(props: { openUrl: (url: string) => void }) {
  const [query, setQuery] = createSignal("");
  const [entries, setEntries] = createSignal<HistoryEntry[]>([]);
  const [more, setMore] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);
  /** An answer to an older question must not replace a newer one. */
  let asked = 0;

  const load = (offset: number) => {
    const mine = ++asked;
    void attempt("Couldn't read your history", async () => {
      const page = await call("history_list", {
        query: query().trim() || undefined,
        limit: PAGE,
        offset,
      });
      if (mine !== asked) return;
      setEntries((old) => (offset ? [...old, ...page.entries] : page.entries));
      setMore(page.hasMore);
      setLoaded(true);
    });
  };
  createEffect(on(query, () => load(0)));
  onCleanup(() => {
    asked += 1;
  });

  const remove = (entry: HistoryEntry) =>
    void attempt("Couldn't remove that page", async () => {
      await call("history_delete", { id: entry.id });
      setEntries((old) => old.filter((e) => e.id !== entry.id));
    });

  /** Entries under the day they belong to, in order. */
  const days = () => {
    const groups: { name: string; entries: HistoryEntry[] }[] = [];
    for (const entry of entries()) {
      const name = day(entry.visitedAt);
      const last = groups.at(-1);
      if (last?.name === name) last.entries.push(entry);
      else groups.push({ name, entries: [entry] });
    }
    return groups;
  };

  return (
    <>
      <div class="se-tools">
        <input
          type="search"
          class="se-field"
          aria-label="Search history"
          placeholder="Search history"
          spellcheck={false}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <Button onClick={() => setClearing(true)}>Clear browsing data…</Button>
      </div>
      <Show when={loaded() && entries().length === 0}>
        <p class="se-empty">
          {query().trim()
            ? "No pages match that."
            : "No history yet. Pages you visit in tabs are listed here."}
        </p>
      </Show>
      <For each={days()}>
        {(group) => (
          <section class="st-group se-day">
            <h3>{group.name}</h3>
            <ul>
              <For each={group.entries}>
                {(entry) => (
                  <li>
                    <time>{clock(entry.visitedAt)}</time>
                    <button
                      type="button"
                      class="se-entry"
                      title={entry.url}
                      onClick={() => props.openUrl(entry.url)}
                    >
                      <span dir="auto">{entry.title || siteName(entry.url)}</span>
                      <small>{siteName(entry.url)}</small>
                    </button>
                    <IconButton
                      icon="close"
                      size={14}
                      label={`Remove ${entry.title || entry.url} from history`}
                      onClick={() => remove(entry)}
                    />
                  </li>
                )}
              </For>
            </ul>
          </section>
        )}
      </For>
      <Show when={more()}>
        <div class="se-actions">
          <Button onClick={() => load(entries().length)}>Show older</Button>
        </div>
      </Show>
      <ClearData open={clearing()} onClose={() => setClearing(false)} onDone={() => load(0)} />
    </>
  );
}

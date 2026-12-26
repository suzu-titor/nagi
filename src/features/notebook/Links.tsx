import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { Mention, Note } from "../../lib/contracts";
import { Button, Icon } from "../../ui";
import { cardOf, cards } from "./cards";
import { linkMention, mentionsOf, titleOf } from "./linked";
import { isBare, mentionLine } from "./mention-line";
import { nameOf, notebooks } from "./pages";
import "./links.css";

/** Who points to a page, and who has its name without a link. Nothing when nobody does. */
export function Links(props: { note: Note; onOpen: (id: string) => void }) {
  const [found, setFound] = createStore<{ all: Mention[] }>({ all: [] });
  const [open, setOpen] = createSignal(false);
  const [linking, setLinking] = createSignal<string | null>(null);
  let root: HTMLElement | undefined;

  /**
   * Changes with every other page that was saved, came or went, and with the name of this one.
   * Typing in this page changes nothing here, so nothing is asked then.
   */
  const news = createMemo(() => {
    const { id } = props.note;
    let count = 0;
    let latest = 0;
    for (const card of cards) {
      if (card.id === id) continue;
      count += 1;
      latest = Math.max(latest, card.updatedAt);
    }
    return `${count} ${latest} ${cardOf(id)?.title ?? ""}`;
  });

  let asked = 0;
  onCleanup(() => {
    asked += 1;
  });
  const look = async () => {
    asked += 1;
    const mine = asked;
    const { id, workspaceId } = props.note;
    try {
      const all = await mentionsOf({ id, workspaceId });
      if (mine === asked) setFound("all", reconcile(all, { key: "noteId" }));
    } catch {
      // What is shown stays, and the next change asks again.
    }
  };
  createEffect(
    on([() => props.note.id, news], ([id], before) => {
      if (before && before[0] !== id) {
        // The other page's links say nothing about this one.
        setFound("all", reconcile([]));
        setOpen(false);
      }
      void look();
    }),
  );

  const linked = createMemo(() => found.all.filter((m) => m.linked));
  const named = createMemo(() => found.all.filter((m) => !m.linked));
  const title = (m: Mention) => titleOf(m.noteId) ?? nameOf(m);

  const link = async (mention: Mention, at: number) => {
    if (linking()) return;
    setLinking(mention.noteId);
    const done = await linkMention(unwrap(mention), props.note);
    await look();
    setLinking(null);
    // The button is gone with its row, so the keyboard goes on with the next one.
    if (!done || (document.activeElement && document.activeElement !== document.body)) return;
    const left = root?.querySelectorAll<HTMLElement>(".nb-link-to") ?? [];
    const row = root?.querySelector<HTMLElement>(`[data-from="${CSS.escape(mention.noteId)}"]`);
    (left[Math.min(at, left.length - 1)] ?? row)?.focus();
  };

  const Row = (own: { mention: Mention; at?: number }) => {
    const line = () => mentionLine(own.mention, titleOf);
    const book = () =>
      own.mention.notebookId === props.note.notebookId
        ? null
        : notebooks.find((b) => b.id === own.mention.notebookId);
    return (
      <li>
        <button
          type="button"
          class="nb-from-page"
          data-from={own.mention.noteId}
          onClick={() => props.onOpen(own.mention.noteId)}
        >
          <span class="nb-from-title">
            <b>{title(own.mention)}</b>
            <Show when={book()}>{(b) => <small>{nameOf(b())}</small>}</Show>
          </span>
          <Show when={!isBare(line())}>
            <span class="nb-from-line">
              {line().before}
              <mark>{line().match}</mark>
              {line().after}
            </span>
          </Show>
        </button>
        <Show when={own.at !== undefined}>
          <Button
            class="nb-link-to"
            aria-label={`Link “${own.mention.text}” in ${title(own.mention)}`}
            aria-disabled={linking() !== null}
            onClick={() => void link(own.mention, own.at ?? 0)}
          >
            Link
          </Button>
        </Show>
      </li>
    );
  };

  return (
    <Show when={found.all.length > 0}>
      <section ref={root} class="nb-links" aria-label="Links to this page">
        <Show when={linked().length > 0}>
          <h2>Linked from</h2>
          <ul>
            <For each={linked()}>{(m) => <Row mention={m} />}</For>
          </ul>
        </Show>
        <Show when={named().length > 0}>
          <button
            type="button"
            class="nb-sources-toggle"
            aria-expanded={open()}
            onClick={() => setOpen(!open())}
          >
            <Icon name="right" size={14} />
            Mentioned without a link
            <span class="nb-count">{named().length}</span>
          </button>
          <Show when={open()}>
            <ul>
              <For each={named()}>{(m, at) => <Row mention={m} at={at()} />}</For>
            </ul>
          </Show>
        </Show>
      </section>
    </Show>
  );
}

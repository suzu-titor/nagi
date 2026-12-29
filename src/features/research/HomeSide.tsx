import { For, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { Research, ResearchSource } from "../../lib/commands/research";
import { Icon, IconButton, openMenu } from "../../ui";
import { writeSourceDrag } from "../conversation";
import { handoffs } from "../handoff/state";
import { saying } from "../handoff/words";
import { MiniCover } from "../notebook/library";
import { nameOf, notebooks } from "../notebook/pages";
import { RecentConversations } from "../shell";
import { openPanels, showPanel } from "../shell/view";
import { NOTES, openWall } from "../sticky";
import { setEditing } from "./dialog-state";
import { openNotebookSwitcher } from "./NotebookSwitcher";
import { openBag, openResearch } from "./place";
import { researchMenu } from "./research-menu";
import { sourceMenu } from "./source-menu";
import { all, saved } from "./state";

function SessionRow(props: { research: Research }) {
  const r = () => props.research;
  const live = () => handoffs.findLast((h) => h.researchId === r().id && h.state === "working");
  const menu = () => researchMenu({ ...r() });
  const label = () => {
    const active = live();
    return active ? `${r().title} (${saying(active)})` : r().title;
  };
  return (
    <li class="sb-row">
      <button
        type="button"
        class="sb-row-main"
        title={label()}
        onClick={() => void openResearch(r().id)}
        onContextMenu={(e) => openMenu(e, r().title, menu())}
      >
        <Icon name="research" size={15} />
        <span class="sb-label">{r().title}</span>
      </button>
      <IconButton
        icon="more"
        size={14}
        label={`More for ${r().title}`}
        aria-haspopup="menu"
        onClick={(e) => openMenu(e.currentTarget, r().title, menu(), "end")}
      />
    </li>
  );
}

function NotebookSourceRow(props: { source: ResearchSource }) {
  const s = () => props.source;
  return (
    <li class="sb-row">
      <button
        type="button"
        class="sb-row-main"
        title={s().title}
        draggable={s().characters > 0}
        onDragStart={(e) => {
          const wsId = workspace()?.id;
          if (wsId && s().characters > 0) {
            writeSourceDrag(e, { workspaceId: wsId, sourceId: s().id, title: s().title });
          }
        }}
        onClick={() => void openResearch(s().researchId, { view: "reader", sourceId: s().id })}
        onContextMenu={(e) => openMenu(e, s().title, sourceMenu(s()))}
      >
        <Icon name={s().url ? "browse" : s().path ? "file" : "notebook"} size={14} />
        <span class="sb-label">{s().title}</span>
      </button>
    </li>
  );
}

/**
 * The sidebar when viewing the Bag or an open Notebook (outside a specific research view).
 * Follows the single hierarchy: Bag -> Notebook -> Research & Sources.
 */
export function HomeSide() {
  const covered = () => session.notebookFull && openPanels().includes("notebook");
  const wall = () => covered() && !session.openNotebookId && session.openNoteId === NOTES;
  const openBook = () =>
    covered() && session.openNotebookId
      ? notebooks.find((b) => b.id === session.openNotebookId)
      : undefined;

  const bookSessions = (bookId: string) =>
    all.filter((r) => r.notebookId === bookId && !r.archived);
  const bookSources = (bookId: string) => {
    const ids = new Set(bookSessions(bookId).map((r) => r.id));
    return saved.filter((s) => ids.has(s.researchId)).slice(0, 12);
  };

  return (
    <Show
      when={openBook()}
      fallback={
        <>
          <button
            type="button"
            class="rs-place"
            aria-current={!covered() && !wall() ? "page" : undefined}
            onClick={openBag}
          >
            <Icon name="notebook" />
            <span>Bag</span>
          </button>
          <button
            type="button"
            class="rs-place"
            aria-current={wall() ? "page" : undefined}
            onClick={() => openWall(true)}
          >
            <Icon name="note" />
            <span>Notes</span>
          </button>
          <div class="rs-lately">
            <h2>Recent conversations</h2>
            <RecentConversations origin="research" limit={4} onOpen={() => showPanel("agent")} />
          </div>
        </>
      }
    >
      {(book) => (
        <>
          <button type="button" class="rs-up" onClick={openBag}>
            <Icon name="back" size={13} />
            Bag
          </button>
          <div class="rs-switcher-bar">
            <button
              type="button"
              class="rs-switcher"
              title="Switch notebook (Ctrl+Shift+B)"
              onClick={openNotebookSwitcher}
            >
              <MiniCover notebook={book()} width={16} />
              <span class="rs-switcher-title">{nameOf(book())}</span>
              <Icon name="down" size={12} />
            </button>
          </div>
          <div class="rs-lately">
            <section class="rs-side-section" aria-label="Research in this notebook">
              <header>
                <h2>Research</h2>
                <IconButton
                  icon="plus"
                  size={13}
                  label="New research in this notebook"
                  onClick={() => setEditing({ notebookId: book().id })}
                />
              </header>
              <ul class="sb-list">
                <For
                  each={bookSessions(book().id)}
                  fallback={<li class="rs-hint">No research sessions yet.</li>}
                >
                  {(r) => <SessionRow research={r} />}
                </For>
              </ul>
            </section>
            <Show when={bookSources(book().id).length > 0}>
              <section class="rs-side-section" aria-label="Sources in this notebook">
                <header>
                  <h2>Sources</h2>
                </header>
                <ul class="sb-list">
                  <For each={bookSources(book().id)}>{(s) => <NotebookSourceRow source={s} />}</For>
                </ul>
              </section>
            </Show>
          </div>
        </>
      )}
    </Show>
  );
}

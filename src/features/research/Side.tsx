import { For, Show } from "solid-js";
import { session } from "../../lib/app-state";
import { Icon, IconButton, Segmented } from "../../ui";
import { MiniCover } from "../notebook/library";
import { nameOf, notebooks } from "../notebook/pages";
import { setEditing } from "./dialog-state";
import { HighlightList } from "./HighlightList";
import { HomeSide } from "./HomeSide";
import { openNotebookSwitcher } from "./NotebookSwitcher";
import { openBag, openResearch, openStart, showList, useResearch } from "./place";
import { ReadingList } from "./ReadingList";
import { openNotebook } from "./Recent";
import { all, current } from "./state";
import "./research.css";

const LISTS = [
  { value: "sources", label: "Sources" },
  { value: "highlights", label: "Highlights" },
  { value: "tabs", label: "Tabs" },
] as const;

/** Research's part of the sidebar: Bag -> Notebook -> Research, Sources and Highlights. */
export function ResearchSide() {
  useResearch();
  const book = () => notebooks.find((b) => b.id === current()?.notebookId);
  const siblings = () => {
    const nbId = current()?.notebookId;
    if (!nbId) return [];
    return all.filter((r) => r.notebookId === nbId && !r.archived && r.id !== current()?.id);
  };
  const at = (view: string) => (session.research.view === view ? "page" : undefined);
  return (
    <div
      class="rs-side"
      data-home={current() ? undefined : ""}
      data-list={current() ? session.research.list : undefined}
    >
      <Show when={current()} fallback={<HomeSide />}>
        {(research) => (
          <>
            <button type="button" class="rs-up" onClick={openBag}>
              <Icon name="back" size={13} />
              Bag
            </button>
            <Show when={book()}>
              {(b) => (
                <div class="rs-switcher-bar">
                  <button
                    type="button"
                    class="rs-switcher"
                    title="Switch notebook (Ctrl+Shift+B)"
                    onClick={openNotebookSwitcher}
                  >
                    <MiniCover notebook={b()} width={16} />
                    <span class="rs-switcher-title">{nameOf(b())}</span>
                    <Icon name="down" size={12} />
                  </button>
                  <IconButton
                    icon="notebook"
                    size={14}
                    label={`Open pages of ${nameOf(b())}`}
                    onClick={() => openNotebook(b().id)}
                  />
                  <IconButton
                    icon="plus"
                    size={14}
                    label="New research in this notebook"
                    onClick={() => setEditing({ notebookId: b().id })}
                  />
                </div>
              )}
            </Show>
            <button type="button" class="rs-place" aria-current={at("desk")} onClick={openStart}>
              <Icon name="research" />
              <span>{research().title}</span>
            </button>
            <Show when={siblings().length > 0}>
              <ul class="sb-list" aria-label="Other research in this notebook">
                <For each={siblings()}>
                  {(other) => (
                    <li class="sb-row">
                      <button
                        type="button"
                        class="sb-row-main"
                        onClick={() => void openResearch(other.id)}
                      >
                        <Icon name="research" size={14} />
                        <span class="sb-label">{other.title}</span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <Segmented
              look="text"
              label="Show in the sidebar"
              value={session.research.list}
              options={[...LISTS]}
              onChange={showList}
            />
            <Show when={session.research.list === "sources"}>
              <ReadingList />
            </Show>
            <Show when={session.research.list === "highlights"}>
              <HighlightList />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

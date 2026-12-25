import { Show } from "solid-js";
import { session } from "../../lib/app-state";
import { Icon, Segmented } from "../../ui";
import { MiniCover } from "../notebook/library";
import { notebooks } from "../notebook/pages";
import { HighlightList } from "./HighlightList";
import { goHome, openStart, showList, useResearch } from "./place";
import { ReadingList } from "./ReadingList";
import { current } from "./state";
import "./research.css";

const LISTS = [
  { value: "sources", label: "Sources" },
  { value: "highlights", label: "Highlights" },
  { value: "tabs", label: "Tabs" },
] as const;

/** Research's part of the sidebar: where it is, and what it has collected. */
export function ResearchSide() {
  useResearch();
  const book = () => notebooks.find((b) => b.id === current()?.notebookId);
  const at = (view: string) => (session.research.view === view ? "page" : undefined);
  return (
    <div class="rs-side" data-list={current() ? session.research.list : undefined}>
      <Show
        when={current()}
        fallback={
          <button
            type="button"
            class="rs-place"
            aria-current={session.research.id ? undefined : at("desk")}
            onClick={goHome}
          >
            <Icon name="research" />
            <span>Research</span>
          </button>
        }
      >
        {(research) => (
          <>
            <button type="button" class="rs-up" onClick={goHome}>
              <Icon name="back" size={13} />
              All research
            </button>
            <button type="button" class="rs-place" aria-current={at("desk")} onClick={openStart}>
              <Show when={book()} fallback={<Icon name="research" />}>
                {(b) => <MiniCover notebook={b()} width={16} />}
              </Show>
              <span>{research().title}</span>
            </button>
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

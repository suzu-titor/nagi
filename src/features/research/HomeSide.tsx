import { For, Show } from "solid-js";
import { session } from "../../lib/app-state";
import type { Research } from "../../lib/commands/research";
import { Icon, IconButton, type IconName, openMenu } from "../../ui";
import { MiniCover } from "../notebook/library";
import { notebooks } from "../notebook/pages";
import { RecentConversations } from "../shell";
import { openPanels, showPanel } from "../shell/view";
import { NOTES, openWall } from "../sticky";
import { setSearching } from "./dialog-state";
import { goHome, openResearch, shelf, showShelf } from "./place";
import { focusQuestion } from "./QuestionBox";
import { openLibrary } from "./Recent";
import { researchMenu } from "./research-menu";
import { all } from "./state";

const RECENT = 8;

function Row(props: { icon: IconName; name: string; current?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      class="rs-place"
      aria-current={props.current ? "page" : undefined}
      onClick={() => props.onClick()}
    >
      <Icon name={props.icon} />
      <span>{props.name}</span>
    </button>
  );
}

function RecentResearch(props: { research: Research }) {
  const r = () => props.research;
  const book = () => notebooks.find((b) => b.id === r().notebookId);
  const menu = () => researchMenu({ ...r() });
  return (
    <li class="sb-row">
      <button
        type="button"
        class="sb-row-main"
        title={r().title}
        onClick={() => void openResearch(r().id)}
        onContextMenu={(e) => openMenu(e, r().title, menu())}
      >
        <Show when={book()} fallback={<Icon name="research" />}>
          {(b) => <MiniCover notebook={b()} width={16} />}
        </Show>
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

/** The sidebar while no research is open: ways to begin, and what was open last. */
export function HomeSide() {
  const covered = () => session.notebookFull && openPanels().includes("notebook");
  const wall = () => covered() && !session.openNotebookId && session.openNoteId === NOTES;
  const library = () => covered() && !session.openNotebookId && !wall();
  const recent = () => all.filter((r) => !r.archived).slice(0, RECENT);
  return (
    <>
      <Row
        icon="plus"
        name="New research"
        current={!covered() && !shelf()}
        onClick={() => {
          goHome();
          focusQuestion();
        }}
      />
      <Row icon="search" name="Search" onClick={() => setSearching(true)} />
      <Row icon="notebook" name="Notebooks" current={library()} onClick={() => openLibrary()} />
      <Row icon="note" name="Notes" current={wall()} onClick={() => openWall(true)} />
      <Row
        icon="file"
        name="Sources"
        current={!covered() && shelf() === "sources"}
        onClick={() => showShelf("sources")}
      />
      <Row
        icon="star"
        name="Favorites"
        current={!covered() && shelf() === "favorites"}
        onClick={() => showShelf("favorites")}
      />
      <div class="rs-lately">
        <Show when={recent().length > 0}>
          <h2 id="rs-lately">Recent research</h2>
          <ul class="sb-list" aria-labelledby="rs-lately">
            <For each={recent()}>{(r) => <RecentResearch research={r} />}</For>
          </ul>
        </Show>
        <h2>Recent conversations</h2>
        <RecentConversations origin="research" limit={5} onOpen={() => showPanel("agent")} />
      </div>
    </>
  );
}

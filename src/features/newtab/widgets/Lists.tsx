/** The lists of what is already in Nagi: notebooks, projects, agents, bookmarks, closed tabs. */
import { createEffect, createSignal, For, type JSX, on, Show } from "solid-js";
import { tabs, workspace, workspaces } from "../../../lib/app-state";
import type { ClosedTab } from "../../../lib/commands/newtab";
import type { Notebook, ThreadSummary, Workspace } from "../../../lib/contracts";
import { call } from "../../../lib/ipc";
import { elsewhere } from "../../../lib/windows";
import { Button } from "../../../ui";
import { conversation, focusComposer, openThread } from "../../conversation";
import { MiniCover } from "../../notebook/library";
import { goTo } from "../../shell/at-work";
import { attempt, bookmarks } from "../../shell/data";
import { goToBuild } from "../../shell/navigate";
import { ProjectTile } from "../../shell/ProjectTile";
import { rail, railProjects, useRail } from "../../shell/rail";
import { StateGlyph } from "../../shell/StateGlyph";
import { siteName, when } from "../../shell/sites";
import {
  isWorking,
  needsYou,
  STATE_WORD,
  type ThreadState,
  threadState,
} from "../../shell/threads";
import { showNotebook } from "../../shell/view";
import { buildWork, isInBuild } from "../../t3";
import { usePage } from "../context";

function List<T>(props: {
  title: string;
  items: T[] | undefined;
  empty: JSX.Element;
  children: (item: T) => JSX.Element;
}) {
  return (
    <div class="nt-list">
      <header class="nt-head">
        <h3>{props.title}</h3>
      </header>
      {/* Nothing is claimed to be empty before it has been read. */}
      <Show when={props.items}>
        {(items) => (
          <Show when={items().length} fallback={<div class="nt-empty">{props.empty}</div>}>
            <ul aria-label={props.title}>
              <For each={items()}>{(item) => <li>{props.children(item)}</li>}</For>
            </ul>
          </Show>
        )}
      </Show>
    </div>
  );
}

function Row(props: {
  name: string;
  detail: string;
  mark?: JSX.Element;
  title?: string;
  /** The detail goes under the name, where neither has to be cut for the other. */
  under?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      class="nt-row"
      data-under={props.under ? "" : undefined}
      title={props.title}
      onClick={() => props.onOpen()}
    >
      {props.mark}
      <span dir="auto">{props.name}</span>
      <small>{props.detail}</small>
    </button>
  );
}

export function Notebooks() {
  const [books, setBooks] = createSignal<Notebook[]>();
  createEffect(
    on(
      () => workspace()?.id,
      (workspaceId) => {
        setBooks(undefined);
        if (!workspaceId) return;
        void attempt("Couldn't list your notebooks", async () => {
          const all = await call("notebook_list", { workspaceId });
          if (workspace()?.id !== workspaceId) return;
          setBooks([...all].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8));
        });
      },
    ),
  );
  const open = (book: Notebook) => showNotebook({ notebookId: book.id, noteId: null });
  return (
    <List
      title="Recent notebooks"
      items={books()}
      empty={
        <>
          <p>No notebooks yet.</p>
          <Button kind="quiet" onClick={() => showNotebook()}>
            Open Notebook
          </Button>
        </>
      }
    >
      {(book) => (
        <Row
          name={book.title}
          detail={book.pages === 1 ? "1 page" : `${book.pages} pages`}
          mark={<MiniCover notebook={book} width={14} />}
          onOpen={() => open(book)}
        />
      )}
    </List>
  );
}

/** Projects with a folder, other than this one. Browsing is not a project. */
const others = () => workspaces().filter((w) => w.path !== null && w.id !== workspace()?.id);

export function Projects() {
  const page = usePage();
  // Their pictures come with the list of all conversations.
  useRail();
  const open = (project: Workspace) =>
    void attempt(`Couldn't open ${project.name}`, () => page.shell.actions.openWorkspace(project));
  return (
    <List
      title="Recent projects"
      items={others().slice(0, 8)}
      empty={
        <>
          <p>No other projects yet.</p>
          <Button kind="quiet" onClick={() => void page.shell.openFolder()}>
            Open a folder
          </Button>
        </>
      }
    >
      {(project) => (
        <Row
          name={project.name}
          detail={when(project.lastOpenedAt)}
          title={project.path ?? undefined}
          mark={<ProjectTile project={project} small />}
          onOpen={() => open(project)}
        />
      )}
    </List>
  );
}

interface Agent {
  thread: ThreadSummary;
  project: Workspace;
  state: ThreadState;
}

/** Conversations that are working or waiting for the person, in any project. */
export function Agents() {
  const page = usePage();
  useRail();
  const agents = (): Agent[] | undefined => {
    if (!rail.ready) return undefined;
    const projects = new Map(railProjects().map((p) => [p.id, p]));
    const found = [...rail.threads, ...buildWork()].flatMap((thread): Agent[] => {
      const project = projects.get(thread.workspaceId);
      const state = threadState(thread, conversation.open);
      return project && (needsYou(state) || isWorking(state)) ? [{ thread, project, state }] : [];
    });
    const order = (a: Agent) => (needsYou(a.state) ? 0 : 1);
    return found.sort((a, b) => order(a) - order(b) || b.thread.activeAt - a.thread.activeAt);
  };

  const open = async (agent: Agent) => {
    if (isInBuild(agent.thread.id)) return goTo(agent.thread, page.shell.actions);
    await attempt("Couldn't open that conversation", async () => {
      const { id: threadId, workspaceId } = agent.thread;
      if (elsewhere("build", { kind: "conversation", mode: "build", threadId, workspaceId }))
        return;
      if (agent.project.id !== workspace()?.id)
        await page.shell.actions.openWorkspace(agent.project);
      goToBuild(focusComposer);
      await openThread(agent.thread.id);
    });
  };

  return (
    <List title="Coding agents" items={agents()} empty={<p>Nothing is working or waiting.</p>}>
      {(agent) => (
        <Row
          name={agent.thread.title}
          detail={`${STATE_WORD[agent.state]}, in ${agent.project.name}`}
          mark={<StateGlyph state={agent.state} />}
          under
          onOpen={() => void open(agent)}
        />
      )}
    </List>
  );
}

export function Bookmarks() {
  const page = usePage();
  return (
    <List
      title="Bookmarks"
      items={bookmarks()}
      empty={<p>Bookmark a page with the star in the address field.</p>}
    >
      {(mark) => (
        <Row
          name={mark.title || siteName(mark.url)}
          detail={siteName(mark.url)}
          under
          title={mark.url}
          onOpen={() => void page.shell.navigate(mark.url, page.tabId())}
        />
      )}
    </List>
  );
}

export function Closed() {
  const page = usePage();
  const [closed, setClosed] = createSignal<ClosedTab[]>();
  // A tab was closed or came back when the list of open ones changes.
  createEffect(
    on(
      () => [workspace()?.id, tabs.map((t) => t.id).join()] as const,
      ([workspaceId]) => {
        if (!workspaceId) return;
        void attempt("Couldn't list closed tabs", async () => {
          const found = await call("newtab_closed", { workspaceId });
          if (workspace()?.id === workspaceId) setClosed(found);
        });
      },
    ),
  );
  return (
    <List title="Recently closed" items={closed()} empty={<p>Tabs you close appear here.</p>}>
      {(tab) => (
        <Row
          name={tab.title || siteName(tab.url)}
          detail={when(tab.closedAt)}
          title={tab.url}
          onOpen={() =>
            void attempt("Couldn't reopen that tab", () => page.shell.actions.reopenTab(tab.id))
          }
        />
      )}
    </List>
  );
}

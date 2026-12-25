/** The lists of what is already in Nagi: notebooks, projects, agents, bookmarks, closed tabs. */
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { tabs, workspace, workspaces } from "../../../lib/app-state";
import type { ClosedTab } from "../../../lib/commands/newtab";
import type { Notebook, ThreadSummary, Workspace } from "../../../lib/contracts";
import { call, on as listen } from "../../../lib/ipc";
import { Button } from "../../../ui";
import { focusComposer, openThread } from "../../conversation";
import { openPage } from "../../notebook";
import { attempt, bookmarks } from "../../shell/data";
import { goToBuild } from "../../shell/navigate";
import { siteName, when } from "../../shell/sites";
import { type ThreadWord, threadWord } from "../../shell/threads";
import { showNotebook } from "../../shell/view";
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
  onOpen: () => void;
}) {
  return (
    <button type="button" class="nt-row" title={props.title} onClick={() => props.onOpen()}>
      {props.mark}
      <span>{props.name}</span>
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
  const open = (book: Notebook) => {
    openPage(book.id, null);
    showNotebook();
  };
  return (
    <List
      title="Recent notebooks"
      items={books()}
      empty={
        <>
          <p>No notebooks yet.</p>
          <Button kind="quiet" onClick={showNotebook}>
            Open Notebook
          </Button>
        </>
      }
    >
      {(book) => (
        <Row
          name={book.title}
          detail={book.pages === 1 ? "1 page" : `${book.pages} pages`}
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
          onOpen={() => open(project)}
        />
      )}
    </List>
  );
}

/** How many projects are asked for their agents, the most recently used first. */
const PROJECTS_ASKED = 8;
const BUSY: ThreadWord[] = ["Waiting for you", "Working"];

interface Agent {
  thread: ThreadSummary;
  project: Workspace;
  word: ThreadWord;
}

/** Conversations that are working or waiting, in any project, as it happens. */
export function Agents() {
  const page = usePage();
  const [agents, setAgents] = createSignal<Agent[]>();
  const projects = createMemo(() => {
    const here = workspace();
    const rest = workspaces().filter((w) => w.id !== here?.id);
    return (here ? [here, ...rest] : rest).slice(0, PROJECTS_ASKED);
  });
  let asked = 0;
  const read = async () => {
    asked += 1;
    const mine = asked;
    const found = await Promise.all(
      projects().map(async (project) => {
        const threads = await call("thread_list", { workspaceId: project.id }).catch(() => []);
        return threads.flatMap((thread): Agent[] => {
          const word = threadWord(thread, null);
          return word && BUSY.includes(word) ? [{ thread, project, word }] : [];
        });
      }),
    );
    if (mine !== asked) return;
    const order = (a: Agent) => (a.word === "Waiting for you" ? 0 : 1);
    setAgents(
      found.flat().sort((a, b) => order(a) - order(b) || b.thread.updatedAt - a.thread.updatedAt),
    );
  };
  createEffect(
    on(
      () =>
        projects()
          .map((p) => p.id)
          .join(),
      () => void read(),
    ),
  );

  onMount(() => {
    let soon: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      soon ??= setTimeout(() => {
        soon = undefined;
        void read();
      }, 300);
    };
    // Only a change of state or a new run moves this list. Words arriving do not.
    const stops = [
      listen("thread:changed", again),
      listen("agent:event", (e) => {
        if (e.kind === "state" || e.kind === "approval" || e.kind === "answered") again();
      }),
    ];
    onCleanup(() => {
      clearTimeout(soon);
      for (const stop of stops) void stop.then((off) => off());
    });
  });

  const open = async (agent: Agent) => {
    await attempt("Couldn't open that conversation", async () => {
      if (agent.project.id !== workspace()?.id)
        await page.shell.actions.openWorkspace(agent.project);
      await openThread(agent.thread.id);
      goToBuild(focusComposer);
    });
  };

  return (
    <List title="Coding agents" items={agents()} empty={<p>Nothing is working right now.</p>}>
      {(agent) => (
        <Row
          name={agent.thread.title}
          detail={`${agent.word}, in ${agent.project.name}`}
          mark={
            <i
              class="nt-state"
              data-shape={agent.word === "Working" ? "turning" : "dot"}
              aria-hidden="true"
            />
          }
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

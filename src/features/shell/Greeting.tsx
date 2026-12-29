import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { saveSession, setSession, setWorkspaces, workspaces } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Bookmark, Note, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Icon, IconButton, openMenu, showToast } from "../../ui";
import { Offer, Sky, Sprig, underSky, useSky, wearSky } from "../sky";
import {
  isInternet,
  lastIn,
  lookOf,
  moveItem,
  SpaceMark,
  SpaceTiles,
  setEditing,
  spaceOf,
} from "../spaces";
import { UserMark } from "../users/Users";
import { Wordmark } from "./Brand";
import { FullscreenNotice } from "./CaptionButtons";
import { attempt, isSampleWorkspace, openSample, pickFolder, setTrusted } from "./data";
import { SiteMark } from "./SiteDialog";
import { hello, siteName, when } from "./sites";
import type { ShellActions } from "./types";

const PROJECTS = 6;
const RECENT_FOR_NOTES = 3;
const LINES = 4;

export function Greeting(props: {
  actions: Pick<ShellActions, "openWorkspace" | "newTab">;
  onSettings: () => void;
}) {
  const [notes, setNotes] = createSignal<Note[]>([]);
  const [marks, setMarks] = createSignal<Bookmark[]>([]);
  const [all, setAll] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [hour, setHour] = createSignal(new Date().getHours());

  onMount(() => {
    const timer = setInterval(() => setHour(new Date().getHours()), 60_000);
    onCleanup(() => clearInterval(timer));
  });

  const recent = createMemo(() =>
    [...workspaces()].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt),
  );
  const last = () => recent()[0];
  const projects = () =>
    recent().filter((w) => w.path !== null && lookOf(w.id).archivedAt === null);
  const shown = () => (all() ? projects() : projects().slice(0, PROJECTS));

  createEffect(() => {
    const from = recent().slice(0, RECENT_FOR_NOTES);
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    if (from.length === 0) {
      setNotes([]);
      setMarks([]);
      return;
    }
    void attempt("Couldn't load recent notes and bookmarks", async () => {
      const [noteLists, markLists] = await Promise.all([
        Promise.all(from.map((w) => call("note_list", { workspaceId: w.id, notebookId: null }))),
        Promise.all(
          [null, ...from.map((w) => w.id)].map((id) => call("bookmark_list", { workspaceId: id })),
        ),
      ]);
      if (stale) return;
      const newest = noteLists.flat().sort((a, b) => b.updatedAt - a.updatedAt);
      setNotes(newest.slice(0, LINES));
      const unique = new Map(markLists.flat().map((b) => [b.id, b]));
      setMarks([...unique.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, LINES));
    });
  });

  const name = (id: string | null) => workspaces().find((w) => w.id === id)?.name;

  const enter = async (get: () => Promise<Workspace | undefined> | Workspace | undefined) => {
    if (busy()) return;
    setBusy(true);
    try {
      const target = await get();
      if (!target) return;
      await attempt(`Couldn't open ${target.name}`, () => props.actions.openWorkspace(target));
    } finally {
      setBusy(false);
    }
  };
  const openNote = (note: Note) =>
    enter(async () => {
      const target = workspaces().find((w) => w.id === note.workspaceId);
      if (!target) return undefined;
      await attempt("Couldn't open that note", async () => {
        await props.actions.openWorkspace(target);
        setSession("openNotebookId", note.notebookId);
        setSession("openNoteId", note.id);
        setSession("layout", "research");
        setSession("panels", "research", "rightPanel", "notebook");
        saveSession();
      });
      return undefined;
    });
  const openMark = (mark: Bookmark) =>
    enter(async () => {
      const target = workspaces().find((w) => w.id === mark.workspaceId) ?? last();
      if (!target) return undefined;
      await attempt("Couldn't open that bookmark", async () => {
        await props.actions.openWorkspace(target);
        await props.actions.newTab(mark.url);
      });
      return undefined;
    });

  const goInto = (space: Space) =>
    enter(() => attempt(`Couldn't open ${space.name}`, () => lastIn(space)));

  const forget = async (target: Workspace) => {
    const done = await attempt(`Couldn't remove ${target.name}`, async () => {
      await call("workspace_forget", { id: target.id });
      setWorkspaces(await call("workspace_list"));
      return true;
    });
    if (done) {
      showToast(
        isSampleWorkspace(target)
          ? "Removed the sample project. Its folder is in the Recycle Bin."
          : `Removed ${target.name} from this list. Its folder is untouched.`,
      );
    }
  };
  const projectMenu = (at: MouseEvent, target: Workspace) =>
    openMenu(at, target.name, [
      { label: "Open", icon: "folder", onSelect: () => void enter(() => target) },
      { label: "Name and look…", icon: "edit", onSelect: () => setEditing({ project: target }) },
      moveItem(target),
      ...(target.trusted
        ? [
            {
              label: "Stop trusting this project",
              icon: "shield" as const,
              onSelect: () => void setTrusted(target, false),
            },
          ]
        : []),
      "separator",
      { label: "Remove from list", icon: "close", onSelect: () => void forget(target) },
    ]);

  const live = useSky(() => true);
  const sky = () => (live.shown() ? live.paint() : null);
  wearSky(live);
  let screen!: HTMLElement;
  let words!: HTMLDivElement;
  /** Where the words lie on the sky, which has its own corner at the top left of the screen. */
  const quiet = () => {
    const [box, from] = [words.getBoundingClientRect(), screen.getBoundingClientRect()];
    const top = box.top - from.top + screen.scrollTop;
    return [box.left - from.left, top, box.right - from.left, top + box.height] as const;
  };

  const first = () => workspaces().length === 0;
  return (
    <main
      ref={screen}
      class="gr"
      data-first={first() ? "" : undefined}
      data-sky={sky()?.tone}
      style={underSky(live)}
    >
      {/* The window is dragged by its top edge; the sky runs up under it. */}
      <div class="gr-drag" aria-hidden="true" />
      <FullscreenNotice floating />
      <Show when={sky()}>
        <div class="gr-sky">
          <Sky live={live} words={quiet} />
        </div>
      </Show>
      <div class="gr-page">
        <header class="gr-top">
          <Wordmark height={34} />
          <UserMark />
          <IconButton
            class="gr-settings"
            icon="settings"
            label="Settings"
            onClick={() => props.onSettings()}
          />
        </header>
        <div ref={words} class="gr-hello">
          <h1>
            {hello(hour())}
            <Show when={live.festive() && sky()}>
              <Sprig />
            </Show>
          </h1>
          <Show
            when={last()}
            fallback={
              <>
                <p>
                  Choose a mode to begin. Each keeps its own tabs, notes and conversations, ready
                  for when you come back.
                </p>
                <div class="gr-buttons">
                  <Button
                    kind="primary"
                    disabled={busy()}
                    onClick={() =>
                      void enter(async () => {
                        await openSample(props.actions);
                        return undefined;
                      })
                    }
                  >
                    Try a sample project
                  </Button>
                  <Button disabled={busy()} onClick={() => void enter(() => pickFolder())}>
                    Open folder
                  </Button>
                </div>
              </>
            }
          >
            {(project) => (
              <>
                <p>
                  {isInternet(project())
                    ? `You were last browsing ${when(project().lastOpenedAt)}.`
                    : `You last had ${project().name} open ${when(project().lastOpenedAt)}.`}
                </p>
                <div class="gr-buttons">
                  <Button kind="primary" disabled={busy()} onClick={() => void enter(project)}>
                    {isInternet(project()) ? "Go on browsing" : `Resume ${project().name}`}
                  </Button>
                  <Button disabled={busy()} onClick={() => void enter(() => pickFolder())}>
                    Open folder
                  </Button>
                  <Show when={projects().length === 0}>
                    <Button
                      kind="quiet"
                      disabled={busy()}
                      onClick={() =>
                        void enter(async () => {
                          await openSample(props.actions);
                          return undefined;
                        })
                      }
                    >
                      Try a sample project
                    </Button>
                  </Show>
                </div>
              </>
            )}
          </Show>
          <Offer />
        </div>
        <SpaceTiles busy={busy()} onOpen={(space) => void goInto(space)} actions={props.actions} />
        <Show when={!first()}>
          <div
            class="gr-lists"
            data-one={
              projects().length === 0 || notes().length + marks().length === 0 ? "" : undefined
            }
          >
            <Show when={projects().length > 0}>
              <section aria-labelledby="gr-projects">
                <h2 id="gr-projects">Projects</h2>
                <ul>
                  <For each={shown()}>
                    {(project) => (
                      <li class="gr-project">
                        <button
                          type="button"
                          class="gr-row"
                          onClick={() => void enter(() => project)}
                          onContextMenu={(e) => projectMenu(e, project)}
                        >
                          <span class="gr-name">
                            <Show when={spaceOf(project)}>
                              {(space) => (
                                <span class="gr-space" title={space().name}>
                                  <SpaceMark space={space()} size={13} />
                                  <span class="ui-hidden">{`${space().name}: `}</span>
                                </span>
                              )}
                            </Show>
                            <span class="sb-label">{project.name}</span>
                          </span>
                          <span class="gr-path" title={project.path ?? undefined}>
                            {/* Isolated so the front of a long path is what gets cut. */}
                            <bdi>{project.path ?? "No folder"}</bdi>
                          </span>
                          <span class="gr-when">{when(project.lastOpenedAt)}</span>
                        </button>
                        <IconButton
                          icon="more"
                          label={`More for ${project.name}`}
                          aria-haspopup="menu"
                          onClick={(e) => projectMenu(e, project)}
                        />
                      </li>
                    )}
                  </For>
                </ul>
                <Show when={projects().length > PROJECTS}>
                  <Button kind="quiet" onClick={() => setAll((v) => !v)}>
                    {all() ? "Show fewer" : `Show all ${projects().length} projects`}
                  </Button>
                </Show>
              </section>
            </Show>
            <div class="gr-side">
              <Show when={notes().length > 0}>
                <section aria-labelledby="gr-notes">
                  <h2 id="gr-notes">Latest notes</h2>
                  <ul>
                    <For each={notes()}>
                      {(note) => (
                        <li>
                          <button type="button" class="gr-row" onClick={() => void openNote(note)}>
                            <Icon name="notebook" />
                            <span class="gr-name">{note.title || "Untitled note"}</span>
                            <span class="gr-when">{name(note.workspaceId)}</span>
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </Show>
              <Show when={marks().length > 0}>
                <section aria-labelledby="gr-marks">
                  <h2 id="gr-marks">Bookmarks</h2>
                  <ul>
                    <For each={marks()}>
                      {(mark) => (
                        <li>
                          <button
                            type="button"
                            class="gr-row"
                            title={mark.url}
                            onClick={() => void openMark(mark)}
                          >
                            <SiteMark url={mark.url} title={mark.title} />
                            <span class="gr-name">{mark.title || siteName(mark.url)}</span>
                            <span class="gr-when">{siteName(mark.url)}</span>
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </main>
  );
}

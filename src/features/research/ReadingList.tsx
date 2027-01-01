import { createEffect, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import { session, workspace } from "../../lib/app-state";
import type { ResearchFolder, ResearchSource, SourceMatch } from "../../lib/commands/research";
import { call } from "../../lib/ipc";
import { Icon, IconButton, type MenuItem, openMenu, rowsMove } from "../../ui";
import { writeSourceDrag } from "../conversation";
import { SiteMark } from "../shell/SiteDialog";
import { askAcross } from "./ask";
import { many, reading } from "./collect";
import { addMenu, setNaming, setSummarizing } from "./dialog-state";
import { openCompare, openSource } from "./place";
import { originOf } from "./Reader";
import { place, sourceMenu, step } from "./source-menu";
import {
  attempt,
  choose,
  chooseNone,
  chosen,
  current,
  deleteFolder,
  folders,
  isChosen,
  loaded,
  sources,
} from "./state";

const DRAG = "application/x-nagi-source";
const SEARCH_DELAY = 150;

type Showing = { unread: boolean; tag: string | null };

export function ReadingList() {
  const [query, setQuery] = createSignal("");
  const [settled, setSettled] = createSignal("");
  const [showing, setShowing] = createSignal<Showing>({ unread: false, tag: null });
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());
  /** Where a dragged source would land: before a row, or into a folder. */
  const [target, setTarget] = createSignal<string | null>(null);
  const [said, setSaid] = createSignal("");
  let root!: HTMLDivElement;

  createEffect(
    on(query, (now) => {
      const timer = setTimeout(() => setSettled(now.trim()), now ? SEARCH_DELAY : 0);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  createEffect(
    on(loaded, () => {
      setQuery("");
      setShowing({ unread: false, tag: null });
    }),
  );
  const [found] = createResource(
    () => {
      const research = current();
      return settled() && research
        ? { workspaceId: research.workspaceId, researchId: research.id, query: settled() }
        : null;
    },
    (what) => call("research_source_search", what),
  );
  const match = (id: string): SourceMatch | undefined =>
    found.error ? undefined : found.latest?.find((m) => m.sourceId === id);
  const visible = (s: ResearchSource) => {
    const { unread, tag } = showing();
    if (unread && s.read && s.id !== session.research.sourceId) return false;
    if (tag && !s.tags.includes(tag)) return false;
    return !settled() || !!match(s.id);
  };
  const shown = () => sources.filter(visible);
  const inFolder = (id: string | null) => shown().filter((s) => s.folderId === id);
  const tags = () =>
    [...new Set(sources.flatMap((s) => s.tags))].sort((a, b) => a.localeCompare(b));
  const narrowed = () => settled() !== "" || showing().unread || showing().tag !== null;

  const openId = () => {
    const { view, sourceId, beside } = session.research;
    return view === "reader" ? [sourceId] : view === "compare" ? beside : [];
  };
  const rows = () => [...root.querySelectorAll<HTMLElement>("[data-source]")];
  const focusRow = (id: string) =>
    root.querySelector<HTMLElement>(`[data-source="${CSS.escape(id)}"]`)?.focus();
  const move = (source: ResearchSource, by: number) => {
    if (!step(source, by)) return;
    setSaid(`${source.title} moved ${by < 0 ? "up" : "down"}`);
    setTimeout(() => focusRow(source.id), 60);
  };
  const key = (e: KeyboardEvent & { currentTarget: HTMLElement }, source: ResearchSource) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const all = rows();
    const at = all.indexOf(e.currentTarget);
    if (by && e.altKey) move(source, by);
    else if (by) all[Math.max(0, Math.min(all.length - 1, at + by))]?.focus();
    else if (e.key === "Home") all[0]?.focus();
    else if (e.key === "End") all.at(-1)?.focus();
    else if (e.key === "x") choose(source.id);
    else if (e.key === "a" && source.characters > 0) void askAcross([source]);
    else return;
    e.preventDefault();
  };

  const filterMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const now = showing();
    const items: MenuItem[] = [
      {
        label: "All sources",
        checked: !now.unread && !now.tag,
        onSelect: () => setShowing({ unread: false, tag: null }),
      },
      {
        label: "Unread",
        checked: now.unread,
        onSelect: () => setShowing({ ...now, unread: !now.unread }),
      },
      ...(tags().length ? [{ heading: "Tags" }] : []),
      ...tags().map((tag) => ({
        label: tag,
        checked: now.tag === tag,
        onSelect: () => setShowing({ ...now, tag: now.tag === tag ? null : tag }),
      })),
      "separator",
      { label: "New folder…", icon: "folder", onSelect: () => setNaming({ folder: null }) },
      {
        label: "Choose all of these",
        icon: "check",
        disabled: shown().length === 0,
        onSelect: () => {
          for (const s of shown()) choose(s.id, true);
        },
      },
    ];
    openMenu(e.currentTarget, "Show and arrange", items, "end");
  };

  const dragged = (e: DragEvent) => e.dataTransfer?.types.includes(DRAG);
  const over = (e: DragEvent, id: string) => {
    if (!dragged(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setTarget(id);
  };
  const drop = (e: DragEvent, folderId: string | null, before: ResearchSource | null) => {
    if (!dragged(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setTarget(null);
    const source = sources.find((s) => s.id === e.dataTransfer?.getData(DRAG));
    if (!source || source.id === before?.id) return;
    // Counted among the others, because it leaves its own place first.
    const others = sources.filter((s) => s.folderId === folderId && s.id !== source.id);
    const at = before ? others.findIndex((s) => s.id === before.id) : null;
    void place(source, folderId, at);
  };

  const Row = (p: { source: ResearchSource }) => {
    const s = () => p.source;
    const current = () => openId().includes(s().id);
    return (
      <li
        class="rs-row"
        data-current={current() ? "" : undefined}
        data-chosen={isChosen(s().id) ? "" : undefined}
        data-gap={target() === s().id ? "" : undefined}
        onDragOver={(e) => over(e, s().id)}
        onDrop={(e) => drop(e, s().folderId, s())}
      >
        <button
          type="button"
          class="rs-row-main"
          data-source={s().id}
          aria-current={current() ? "page" : undefined}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown X A"
          title={s().title}
          draggable={true}
          onDragStart={(e) => {
            e.dataTransfer?.setData(DRAG, s().id);
            const workspaceId = workspace()?.id;
            if (workspaceId && s().characters > 0) {
              writeSourceDrag(e, { workspaceId, sourceId: s().id, title: s().title });
            }
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove";
          }}
          onDragEnd={() => setTarget(null)}
          onClick={() => openSource(s().id)}
          onContextMenu={(e) => openMenu(e, s().title, sourceMenu(s()))}
          onKeyDown={(e) => key(e, s())}
        >
          <span class="rs-mark" aria-hidden="true">
            <Show when={!reading[s().id]} fallback={<span class="sb-loading" />}>
              <Show when={s().url} fallback={<Icon name={s().path ? "file" : "notebook"} />}>
                {(url) => <SiteMark url={url()} title={s().title} />}
              </Show>
            </Show>
          </span>
          <span class="rs-row-text">
            <span class="rs-row-title" data-unread={s().read ? undefined : ""}>
              {s().title}
              <Show when={!s().read}>
                <span class="ui-hidden">, unread</span>
              </Show>
            </span>
            <span class="rs-row-from">
              <Show when={settled() && match(s().id)?.passage} fallback={from(s())}>
                {(passage) => passage()}
              </Show>
            </span>
          </span>
        </button>
        <input
          type="checkbox"
          class="rs-tick"
          aria-label={`Choose ${s().title}`}
          checked={isChosen(s().id)}
          onChange={(e) => choose(s().id, e.currentTarget.checked)}
        />
        <IconButton
          icon="more"
          size={14}
          label={`More for ${s().title}`}
          aria-haspopup="menu"
          tabIndex={-1}
          onClick={(e) => openMenu(e.currentTarget, s().title, sourceMenu(s()), "end")}
        />
      </li>
    );
  };

  const Folder = (p: { folder: ResearchFolder }) => {
    const open = () => narrowed() || !closed().has(p.folder.id);
    const toggle = () => {
      const next = new Set(closed());
      if (!next.delete(p.folder.id)) next.add(p.folder.id);
      setClosed(next);
    };
    const menu = (at: MouseEvent & { currentTarget: HTMLElement }) =>
      openMenu(at.currentTarget, p.folder.name, [
        { label: "Rename…", icon: "edit", onSelect: () => setNaming({ folder: { ...p.folder } }) },
        {
          label: "Delete folder",
          icon: "trash",
          onSelect: () =>
            void attempt("The folder could not be deleted.", () => deleteFolder({ ...p.folder })),
        },
      ]);
    const inside = () => inFolder(p.folder.id);
    return (
      <Show when={!narrowed() || inside().length > 0}>
        <li
          class="rs-folder"
          data-into={target() === p.folder.id ? "" : undefined}
          onDragOver={(e) => over(e, p.folder.id)}
          onDrop={(e) => drop(e, p.folder.id, null)}
        >
          <div class="rs-folder-head">
            <button type="button" aria-expanded={open()} onClick={toggle}>
              <Icon name={open() ? "down" : "right"} size={12} />
              <span>{p.folder.name}</span>
              <small>{inside().length}</small>
            </button>
            <IconButton
              icon="more"
              size={14}
              label={`More for the folder ${p.folder.name}`}
              aria-haspopup="menu"
              onClick={menu}
            />
          </div>
          <Show when={open()}>
            <ul ref={rowsMove}>
              <For each={inside()}>{(source) => <Row source={source} />}</For>
            </ul>
          </Show>
        </li>
      </Show>
    );
  };

  const picked = () => chosen();
  return (
    <div class="rs-list" ref={root}>
      <div class="rs-tools">
        <label class="lib-search">
          <Icon name="search" size={14} />
          <input
            type="text"
            aria-label="Search in the sources"
            placeholder="Search"
            autocomplete="off"
            spellcheck={false}
            maxLength={200}
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query()) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              } else if (e.key === "ArrowDown") rows()[0]?.focus();
            }}
          />
        </label>
        <IconButton
          icon="settings"
          size={15}
          label={narrowed() ? "Show and arrange, not all are shown" : "Show and arrange"}
          pressed={showing().unread || showing().tag !== null}
          aria-haspopup="menu"
          onClick={filterMenu}
        />
        <IconButton
          icon="plus"
          label="Add a source"
          aria-haspopup="menu"
          onClick={(e) => openMenu(e.currentTarget, "Add a source", addMenu(), "end")}
        />
      </div>
      <Show when={showing().unread || showing().tag}>
        <p class="rs-only">
          {showing().unread ? "Unread only" : ""}
          {showing().unread && showing().tag
            ? ", with the tag "
            : showing().tag
              ? "With the tag "
              : ""}
          {showing().tag}
          <button type="button" onClick={() => setShowing({ unread: false, tag: null })}>
            Show all
          </button>
        </p>
      </Show>
      <ul
        class="rs-rows"
        aria-label="Sources"
        onDragOver={(e) => over(e, "end")}
        onDrop={(e) => drop(e, null, null)}
      >
        <For each={inFolder(null)}>{(source) => <Row source={source} />}</For>
        <For each={folders}>{(folder) => <Folder folder={folder} />}</For>
        <Show when={loaded() && shown().length === 0}>
          <li class="rs-hint">
            {sources.length === 0
              ? "Nothing collected yet. Add a page, a file or a note with the plus above."
              : found.error
                ? "The search did not work. Try again."
                : "No source fits."}
          </li>
        </Show>
      </ul>
      <Show when={picked().length > 0}>
        <div
          class="rs-chosen"
          role="toolbar"
          aria-label={`${many(picked().length, "source")} chosen`}
        >
          <p>
            {many(picked().length, "source")} chosen
            <IconButton icon="close" size={12} label="Choose none" onClick={chooseNone} />
          </p>
          <button
            type="button"
            title="Put the chosen sources into a message"
            onClick={() => void askAcross(picked())}
          >
            Ask
          </button>
          <button
            type="button"
            title={
              picked().length < 2 || picked().length > 3
                ? "Choose two or three sources to compare"
                : "Read them side by side"
            }
            disabled={picked().length < 2 || picked().length > 3}
            onClick={() => openCompare(picked().map((s) => s.id))}
          >
            Compare
          </button>
          <button
            type="button"
            title="Write a cited summary into the notebook"
            onClick={() => setSummarizing(picked())}
          >
            Summary
          </button>
        </div>
      </Show>
      <p class="ui-hidden" role="status">
        {said()}
      </p>
    </div>
  );
}

const from = (s: ResearchSource) =>
  reading[s.id] ? "Reading page…" : s.characters ? originOf(s) : `${originOf(s)}, no text saved`;

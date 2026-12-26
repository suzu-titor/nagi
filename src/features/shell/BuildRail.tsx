import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { TalkFilter, ThreadSummary, Workspace } from "../../lib/contracts";
import { Icon, openMenu, Segmented, useGlide, useListMotion } from "../../ui";
import {
  conversation,
  focusComposer,
  modelName,
  newThread,
  openThread,
  threadId,
} from "../conversation";
import type { ShellController } from "./controller";
import { attempt } from "./data";
import { LAYOUTS } from "./layouts";
import { goToLayout } from "./navigate";
import { FIRST, ProjectGroup } from "./ProjectGroup";
import {
  chooseFilter,
  endPassing,
  lookOf,
  rail,
  railFilter,
  railProjects,
  useRail,
  useWritten,
  waitingModes,
} from "./rail";
import { ThreadRow } from "./ThreadRow";
import { markThread, useThreadActions } from "./thread-actions";
import {
  arrange,
  FILTERS,
  filterName,
  needsYou,
  placeOf,
  providerWord,
  type RailGroup,
  threadState,
} from "./threads";
import { showTalk } from "./view";
import { isBrowsing } from "./workspaces";

const NOTHING: Record<TalkFilter, string> = {
  ...{ mode: "Nothing matches.", all: "Nothing matches." },
  browse: "No conversations from Browse yet.",
  research: "No conversations from Research yet.",
  build: "No conversations from Build yet.",
  favorites: "No favorites yet. Add one from the menu of a conversation.",
  settled: "Nothing is settled.",
  needs: "Nothing needs you right now.",
  working: "Nothing is working right now.",
  unread: "You have read everything.",
  archived: "Nothing is archived.",
};

/** Build's rail: every project with its conversations, then what is settled. */
export function BuildRail(props: { shell: ShellController; width: number | null }) {
  let scroller!: HTMLDivElement;
  const now = useRail();
  const [search, setSearch] = createSignal("");
  const filter = railFilter;
  const [settledOpen, setSettledOpen] = createSignal(false);
  const [earlierOpen, setEarlierOpen] = createSignal(true);
  onCleanup(endPassing);
  /** Projects whose whole list is shown. */
  const [whole, setWhole] = createSignal<ReadonlySet<string>>(new Set());

  const state = (t: ThreadSummary) => threadState(t, conversation.open);
  const browsing = () => (isBrowsing(workspace()) ? workspace() : null);
  const projects = createMemo(() => {
    const free = browsing();
    return free ? [free, ...railProjects()] : railProjects();
  });
  // Browsing without a project is not kept, so only the open list knows its conversations.
  const threads = createMemo(() =>
    browsing() ? [...conversation.list, ...rail.threads] : rail.threads,
  );
  const words = (t: ThreadSummary) =>
    t.provider ? `${providerWord(t.provider)} ${modelName(t.provider, t.model) ?? ""}` : "";
  // Titles answer at once. What was written inside is asked for when the typing rests.
  const written = useWritten(search);
  const shown = createMemo(() =>
    arrange(threads(), projects(), {
      ...{ filter: filter(), mode: "build", search: search(), written: written() },
      ...{ state, words },
    }),
  );
  const searching = () => search().trim() !== "";
  const narrowed = () => searching() || (filter() !== "all" && filter() !== "mode");
  /** Asked for by state or by words, so whatever matches is shown, wherever it is put away. */
  const looking = () => searching() || (placeOf(filter(), "build") === null && filter() !== "all");
  const isOpen = (id: string) => narrowed() || !lookOf(id)?.folded;
  const showsSettled = () => settledOpen() || looking();
  const showsEarlier = () => earlierOpen() || looking();
  const EARLIER = "earlier";
  const earlier = () =>
    looking() || whole().has(EARLIER) || shown().earlier.length <= FIRST + 1
      ? shown().earlier
      : shown().earlier.filter((t, i) => i < FIRST || t.id === threadId() || needsYou(state(t)));
  /** A sign on what is from elsewhere. What a search found says where it is from in any case. */
  const from = (t: ThreadSummary) => (searching() || t.origin !== "build" ? t.origin : null);
  const count = () =>
    shown().groups.reduce((n, g) => n + g.threads.length, 0) +
    shown().earlier.length +
    shown().settled.length +
    shown().archived.length;

  /** The first few, and any further down that the person is in or that need them. */
  const rowsOf = (g: RailGroup) =>
    narrowed() || whole().has(g.project.id) || g.threads.length <= FIRST + 1
      ? g.threads
      : g.threads.filter(
          (t, i) => i < FIRST || t.id === threadId() || t.unread || needsYou(state(t)),
        );
  const canShowFewer = (g: RailGroup) =>
    !narrowed() && whole().has(g.project.id) && g.threads.length > FIRST + 1;
  const setAll = (id: string, all: boolean) =>
    setWhole((before) => {
      const next = new Set(before);
      if (all) next.add(id);
      else next.delete(id);
      return next;
    });

  const rows = () => [
    ...shown().groups.flatMap((g) => (isOpen(g.project.id) ? rowsOf(g) : [])),
    ...(showsSettled() ? shown().settled : []),
    ...shown().archived,
    ...(showsEarlier() ? earlier() : []),
  ];
  const actions = useThreadActions({
    actions: () => props.shell.actions,
    root: () => scroller,
    rows,
    empty: () => scroller.closest("nav")?.querySelector<HTMLElement>(".bw-new"),
  });

  /* The keyboard: one stop for Tab, then arrows over projects and conversations alike. */
  const stops = createMemo(() => [
    ...shown().groups.flatMap((g) => [
      `project:${g.project.id}`,
      ...(isOpen(g.project.id)
        ? [
            ...rowsOf(g).map((t) => t.id),
            ...(rowsOf(g).length < g.threads.length || canShowFewer(g)
              ? [`more:${g.project.id}`]
              : []),
          ]
        : []),
    ]),
    ...(shown().settled.length > 0 ? ["settled"] : []),
    ...(showsSettled() ? shown().settled.map((t) => t.id) : []),
    ...shown().archived.map((t) => t.id),
    ...(shown().earlier.length > 0 ? [EARLIER] : []),
    ...(showsEarlier() ? earlier().map((t) => t.id) : []),
    ...(showsEarlier() && earlier().length < shown().earlier.length ? [`more:${EARLIER}`] : []),
  ]);
  const [last, setLast] = createSignal<string | null>(null);
  const stop = createMemo(() => {
    const all = stops();
    return [last(), threadId()].find((id) => id !== null && all.includes(id)) ?? all[0];
  });
  createEffect(on(threadId, (id) => setLast(id), { defer: true }));
  const walk = (e: KeyboardEvent) => {
    const from = (e.target as Element).closest<HTMLElement>("[data-nav]")?.dataset.nav;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || from === undefined) return;
    const all = stops();
    const at = all.indexOf(from);
    const to = {
      ArrowDown: Math.min(at + 1, all.length - 1),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: all.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    scroller.querySelector<HTMLElement>(`[data-nav="${CSS.escape(all[to] ?? "")}"]`)?.focus();
  };

  useGlide(() => scroller, threadId, ".sb-row[data-current]");

  /** Someone working in Build expects to stay there in the next project. */
  const inProject = (target: Workspace, then: () => unknown) =>
    attempt(`Couldn't open ${target.name}`, async () => {
      if (workspace()?.id !== target.id) {
        await props.shell.actions.openWorkspace(target);
        goToLayout("build");
      }
      showTalk();
      await then();
    });
  const start = (target: Workspace) =>
    void props.shell.askAfter(() => inProject(target, newThread));
  const open = (t: ThreadSummary) => {
    const target = projects().find((p) => p.id === t.workspaceId);
    if (!target) return;
    void inProject(target, () => openThread(t.id));
    if (props.width === null) focusComposer();
  };

  const row = (t: ThreadSummary, project?: Workspace) => (
    <ThreadRow
      thread={t}
      state={state(t)}
      now={now()}
      current={t.id === threadId()}
      reachable={stop() === t.id}
      project={project}
      from={from(t)}
      renaming={actions.renaming() === t.id}
      onRenamed={(title) => actions.renamed(t, title)}
      action={
        t.settled || t.archived
          ? { label: "Restore", icon: "reload", run: () => void markThread(t, "restore") }
          : t.temporary || !t.state
            ? null
            : { label: "Settle", icon: "check", run: () => void markThread(t, "settle") }
      }
      onOpen={() => open(t)}
      onMenu={(at) => actions.menu(at, t)}
      onKey={(e) => actions.key(e, t)}
      onFocus={() => setLast(t.id)}
    />
  );
  const Mixed = (list: { label: string; threads: ThreadSummary[] }) => {
    let ul!: HTMLUListElement;
    useListMotion(() => ul);
    return (
      <ul ref={ul} class="bw-threads" aria-label={list.label}>
        <For each={list.threads}>
          {(t) =>
            row(
              t,
              projects().find((p) => p.id === t.workspaceId),
            )
          }
        </For>
      </ul>
    );
  };

  const openFilter = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    openMenu(
      e.currentTarget,
      "Show",
      FILTERS.flatMap((group, i) => [
        ...(i ? ["separator" as const] : []),
        { heading: group.heading },
        ...group.options.map(({ value, label }) => ({
          ...{ label, checked: filter() === value, onSelect: () => chooseFilter(value) },
        })),
      ]),
      "end",
    );

  return (
    <nav
      id="nagi-rail"
      class="sb bw-rail"
      aria-label="Conversations"
      data-region="rail"
      style={props.width === null ? undefined : { width: `${props.width}px` }}
    >
      <button
        type="button"
        class="bw-new"
        aria-current={threadId() ? undefined : "page"}
        onClick={() => {
          const here = workspace();
          if (here) start(here);
        }}
      >
        <Icon name="plus" />
        New conversation
      </button>
      <div class="bw-find">
        <Icon name="search" size={14} />
        <input
          type="text"
          aria-label="Search conversations"
          placeholder="Search"
          value={search()}
          onInput={(e) => setSearch(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && search()) {
              e.preventDefault();
              e.stopPropagation();
              setSearch("");
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              const first = stops()[0];
              if (first) scroller.querySelector<HTMLElement>("[data-nav]")?.focus();
            }
          }}
        />
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={`Show: ${filterName(filter())}`}
          data-on={filter() === "mode" ? undefined : ""}
          onClick={openFilter}
        >
          {filterName(filter())}
          <Icon name="down" size={12} />
        </button>
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: hears the arrow keys from the rows inside */}
      <div ref={scroller} class="sb-scroll" onKeyDown={walk}>
        <For each={shown().groups.map((g) => g.project.id)}>
          {(id) => {
            const group = () => shown().groups.find((g) => g.project.id === id) as RailGroup;
            return (
              <Show when={group()}>
                <ProjectGroup
                  group={group()}
                  rows={rowsOf(group())}
                  all={threads().filter((t) => t.workspaceId === id)}
                  state={state}
                  open={isOpen(id)}
                  reachable={(key) => stop() === key}
                  onFocus={setLast}
                  onNew={() => start(group().project)}
                  onSwitch={() => void inProject(group().project, () => {})}
                  onTrust={props.shell.askTrust}
                  onOpenProject={() => void props.shell.openFolder()}
                  onMore={() => setAll(id, true)}
                  onFewer={canShowFewer(group()) ? () => setAll(id, false) : null}
                  actions={props.shell.actions}
                  nothing={
                    filter() === "mode" ? "Nothing from Build yet." : "No conversations yet."
                  }
                >
                  {(t) => row(t)}
                </ProjectGroup>
              </Show>
            );
          }}
        </For>
        <Show when={shown().settled.length > 0}>
          <section class="bw-aside">
            <button
              type="button"
              class="bw-aside-head"
              data-nav="settled"
              aria-expanded={showsSettled()}
              tabIndex={stop() === "settled" ? 0 : -1}
              onClick={() => setSettledOpen((v) => !v)}
              onFocus={() => setLast("settled")}
            >
              <Icon name={showsSettled() ? "down" : "right"} size={12} />
              Settled
              <span class="bw-count">{shown().settled.length}</span>
            </button>
            <Show when={showsSettled()}>
              <Mixed label="Settled conversations" threads={shown().settled} />
            </Show>
          </section>
        </Show>
        <Show when={shown().archived.length > 0}>
          <section class="bw-aside">
            <h2 class="bw-aside-head">Archived</h2>
            <Mixed label="Archived conversations" threads={shown().archived} />
          </section>
        </Show>
        <Show when={shown().earlier.length > 0}>
          <section class="bw-aside">
            <button
              type="button"
              class="bw-aside-head"
              data-nav={EARLIER}
              aria-expanded={showsEarlier()}
              title="From before Browse, Research and Build had lists of their own"
              tabIndex={stop() === EARLIER ? 0 : -1}
              onClick={() => setEarlierOpen((v) => !v)}
              onFocus={() => setLast(EARLIER)}
            >
              <Icon name={showsEarlier() ? "down" : "right"} size={12} />
              Earlier
              <span class="bw-count">{shown().earlier.length}</span>
            </button>
            <Show when={showsEarlier()}>
              <Mixed label="Earlier conversations" threads={earlier()} />
              <Show when={earlier().length < shown().earlier.length}>
                <button
                  type="button"
                  class="bw-more"
                  data-nav={`more:${EARLIER}`}
                  tabIndex={stop() === `more:${EARLIER}` ? 0 : -1}
                  onClick={() => setAll(EARLIER, true)}
                  onFocus={() => setLast(`more:${EARLIER}`)}
                >
                  Show {shown().earlier.length - earlier().length} more
                </button>
              </Show>
            </Show>
          </section>
        </Show>
        <Show when={narrowed() && rail.ready && count() === 0}>
          <p class="sb-empty" role="status">
            {search().trim() ? NOTHING.all : NOTHING[filter()]}
          </p>
        </Show>
        <Show when={!narrowed()}>
          <button type="button" class="bw-open" onClick={() => void props.shell.openFolder()}>
            <Icon name="folder" />
            Open another project
          </button>
        </Show>
      </div>

      <actions.Confirm />
      <div class="sb-foot">
        <Segmented
          look="float"
          label="Layout"
          value="build"
          options={LAYOUTS.map(({ value, label }) => ({ value, label }))}
          marks={waitingModes()}
          onChange={goToLayout}
        />
      </div>
    </nav>
  );
}

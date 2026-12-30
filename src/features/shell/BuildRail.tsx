import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ThreadGroup } from "../../lib/commands/threads";
import type { TalkFilter, ThreadSummary, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { sidebarSide } from "../../lib/prefs/frame";
import {
  Icon,
  IconButton,
  type IconName,
  openMenu,
  showToast,
  useGlide,
  useListMotion,
} from "../../ui";
import {
  addContext,
  addFiles,
  conversation,
  focusComposer,
  modelName,
  nameOf,
  newThread,
  openThread,
  patchDraft,
  talkItem,
  threadId,
} from "../conversation";
import { Player } from "../player";
import { TasksLine } from "../tasks/TaskLayers";
import { ModeSwitch } from "../windows/ModeSwitch";
import type { ShellController } from "./controller";
import { attempt } from "./data";
import { useJumpHints } from "./jump-hints";
import { goToLayout } from "./navigate";
import { FIRST, ProjectGroup } from "./ProjectGroup";
import { ProjectTile } from "./ProjectTile";
import { AddProjectDialog, ProjectSettingsDialog } from "./RailDialogs";
import { RailFilterMenu } from "./RailFilterMenu";
import {
  chooseFilter,
  clones,
  deleteGroup,
  dismissClone,
  endPassing,
  lookOf,
  projectScope,
  rail,
  railFilter,
  railGrouped,
  railProjects,
  refreshAll,
  retryClone,
  runUndo,
  setCloneMessage,
  setProjectScope,
  updateGroup,
  useRail,
  useSecondTick,
  useSnoozeWake,
  useWritten,
} from "./rail";
import { GROUP_ICON_SET, ThreadGroupDialog } from "./ThreadGroupDialog";
import { hideHoverCard, ThreadHoverCardHost } from "./ThreadHoverCard";
import { ThreadRow } from "./ThreadRow";
import { bulkMark, markThread, snoozeThread, useThreadActions, wakeThread } from "./thread-actions";
import {
  arrange,
  arrangeFlat,
  filterName,
  isBackgroundWorking,
  isSnoozed,
  needsYou,
  placeOf,
  providerWord,
  type RailGroup,
  threadState,
} from "./threads";
import { arrangement, showTalk } from "./view";
import { isBrowsing } from "./workspaces";
import "./rail.css";

const NOTHING: Record<TalkFilter, string> = {
  mode: "No threads yet.",
  all: "No matching threads.",
  browse: "No conversations from Browse yet.",
  research: "No conversations from Research yet.",
  build: "No conversations from Build yet.",
  favorites: "No pinned threads yet.",
  settled: "Nothing is settled.",
  needs: "Nothing needs you right now.",
  working: "Nothing is working right now.",
  unread: "You have read everything.",
  archived: "Nothing is archived.",
};

type SweepAction = "settle" | "restore" | "wake";

interface DragState {
  threadId: string;
  sourceSection: "pinned" | "active";
  overId: string | null;
  overEdge: "before" | "after";
  overSection: "pinned" | "active" | "settled" | "composer" | null;
}

/** Whether `target` is inside an editable field where Ctrl+Z belongs to text editing. */
function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true']")) return true;
  return false;
}

/**
 * Build's sidebar: flat chronological list of threads across projects (with
 * grouping as a choice), Pinned / Active / Working / Snoozed / Settled sections,
 * drag to reorder & pin, sweep-to-settle, multi-select, hover card, snooze,
 * background clones, Add project, Project settings, and 5-second Ctrl+Z undo.
 */
export function BuildRail(props: { shell: ShellController; width: number | null }) {
  let navEl!: HTMLElement;
  let scroller!: HTMLDivElement;

  const now = useRail();
  const [search, setSearch] = createSignal("");
  const filter = railFilter;
  const [workingOpen, setWorkingOpen] = createSignal(false);
  const [snoozedOpen, setSnoozedOpen] = createSignal(false);
  const [settledOpen, setSettledOpen] = createSignal(false);
  const [earlierOpen, setEarlierOpen] = createSignal(false);
  const [whole, setWhole] = createSignal<ReadonlySet<string>>(new Set());

  // Multi-select state
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [selectionAnchor, setSelectionAnchor] = createSignal<string | null>(null);

  // Dialogs
  const [addProjectOpen, setAddProjectOpen] = createSignal(false);
  const [settingsProject, setSettingsProject] = createSignal<Workspace | null>(null);
  const [editingGroup, setEditingGroup] = createSignal<ThreadGroup | null>(null);

  useJumpHints();

  // Drag-to-reorder & press-and-drag Settle sweep
  const [drag, setDrag] = createSignal<DragState | null>(null);
  const [sweep, setSweep] = createSignal<{ action: SweepAction; ids: ReadonlySet<string> } | null>(
    null,
  );

  onCleanup(() => {
    endPassing();
    hideHoverCard();
  });

  const state = (t: ThreadSummary) => threadState(t, conversation.open);
  const browsing = () => (isBrowsing(workspace()) ? workspace() : null);
  const projects = createMemo(() => {
    const free = browsing();
    return free ? [free, ...railProjects()] : railProjects();
  });
  const projectById = createMemo(() => new Map(projects().map((p) => [p.id, p])));
  const threads = createMemo(() =>
    browsing() ? [...conversation.list, ...rail.threads] : rail.threads,
  );
  const words = (t: ThreadSummary) =>
    t.provider ? `${providerWord(t.provider)} ${modelName(t.provider, t.model) ?? ""}` : "";
  const written = useWritten(search);

  // Live second ticker runs only while a visible thread is working/queued.
  const anyWorking = createMemo(() => threads().some((t) => isBackgroundWorking(state(t))));
  const liveNow = useSecondTick(anyWorking);
  useSnoozeWake(threads);

  const flat = createMemo(() =>
    arrangeFlat(threads(), projects(), {
      filter: filter(),
      mode: "build",
      search: search(),
      written: written(),
      projectIds: projectScope(),
      now: now(),
      state,
      words,
    }),
  );

  const grouped = createMemo(() =>
    arrange(threads(), projects(), {
      filter: filter(),
      mode: "build",
      search: search(),
      written: written(),
      projectIds: projectScope(),
      now: now(),
      state,
      words,
    }),
  );

  const searching = () => search().trim() !== "";
  const narrowed = () =>
    searching() || projectScope().size > 0 || (filter() !== "all" && filter() !== "mode");
  const looking = () => searching() || (placeOf(filter(), "build") === null && filter() !== "all");
  const isOpen = (id: string) => narrowed() || !lookOf(id)?.folded;
  const showsWorking = () => workingOpen() || looking();
  const showsSnoozed = () => snoozedOpen() || looking();
  const showsSettled = () => settledOpen() || looking();
  const showsEarlier = () => earlierOpen() || looking();
  const EARLIER = "earlier";
  const from = (t: ThreadSummary) => (searching() || t.origin !== "build" ? t.origin : null);
  const hoverSide = () => (sidebarSide(arrangement()) === "right" ? "left" : "right");

  // Unsent local loose draft (typing in a brand-new thread before sending)
  const looseDraftPreview = createMemo(() => {
    if (threadId() !== null) return null;
    const text = conversation.loose.build.text;
    const firstLine = text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean);
    if (!firstLine) return null;
    const here = workspace();
    if (!here) return null;
    const scope = projectScope();
    if (scope.size > 0 && !scope.has(here.id)) return null;
    return { project: here, preview: firstLine };
  });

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

  /** Flat visible rows top-to-bottom, used for Shift+click range select and keyboard navigation. */
  const visibleRows = createMemo<ThreadSummary[]>(() => {
    if (railGrouped()) {
      const g = grouped();
      return [
        ...g.groups.flatMap((group) => (isOpen(group.project.id) ? rowsOf(group) : [])),
        ...(showsSnoozed() ? g.snoozed : []),
        ...(showsSettled() ? g.settled : []),
        ...g.archived,
        ...(showsEarlier() ? g.earlier : []),
      ];
    }
    const f = flat();
    return [
      ...f.drafts,
      ...f.pinned,
      ...f.active,
      ...(showsWorking() ? f.working : []),
      ...(showsSnoozed() ? f.snoozed : []),
      ...(showsEarlier() ? f.earlier : []),
      ...(showsSettled() ? f.settled : []),
      ...f.archived,
    ];
  });

  const groupedActive = createMemo(() => {
    const groups = rail.groups;
    if (groups.length === 0)
      return {
        sections: [] as { group: ThreadGroup; threads: ThreadSummary[] }[],
        rest: flat().active,
      };
    const byGroup = new Map<string, ThreadSummary[]>();
    const known = new Set(groups.map((g) => g.id));
    const rest: ThreadSummary[] = [];
    for (const t of flat().active) {
      if (t.groupId && known.has(t.groupId)) {
        byGroup.set(t.groupId, [...(byGroup.get(t.groupId) ?? []), t]);
      } else {
        rest.push(t);
      }
    }
    const sections = groups
      .map((group) => ({ group, threads: byGroup.get(group.id) ?? [] }))
      .filter((s) => s.threads.length > 0 || !narrowed());
    return { sections, rest };
  });

  const jumpMap = createMemo(() => {
    const map = new Map<string, number>();
    const list = visibleRows().filter((t) => !t.settled && !t.archived);
    for (let i = 0; i < Math.min(9, list.length); i += 1) {
      const item = list[i];
      if (item) map.set(item.id, i + 1);
    }
    return map;
  });

  const onCloneReady = (opened: Workspace, firstMessage?: string) => {
    void inProject(opened, async () => {
      await newThread();
      if (firstMessage) {
        patchDraft({ text: firstMessage });
        focusComposer();
      }
    });
  };

  const totalCount = createMemo(() => {
    if (railGrouped()) {
      const g = grouped();
      return (
        g.groups.reduce((n, grp) => n + grp.threads.length, 0) +
        g.snoozed.length +
        g.earlier.length +
        g.settled.length +
        g.archived.length
      );
    }
    const f = flat();
    return (
      f.drafts.length +
      f.pinned.length +
      f.active.length +
      f.working.length +
      f.snoozed.length +
      f.earlier.length +
      f.settled.length +
      f.archived.length +
      (looseDraftPreview() ? 1 : 0)
    );
  });

  const actions = useThreadActions({
    actions: () => props.shell.actions,
    root: () => scroller,
    rows: visibleRows,
    empty: () => navEl?.querySelector<HTMLElement>(".rl-new-btn"),
  });

  const clearSelection = () => {
    setSelected(new Set<string>());
    setSelectionAnchor(null);
  };

  const selectedThreads = createMemo(() => {
    const ids = selected();
    if (ids.size === 0) return [];
    const byId = new Map(threads().map((t) => [t.id, t]));
    return [...ids].map((id) => byId.get(id)).filter((t): t is ThreadSummary => t !== undefined);
  });

  // Ctrl+Z undo while list has focus or nothing editable has focus.
  onMount(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && selected().size > 0) {
        clearSelection();
        return;
      }
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "z") {
        if (isEditableElement(document.activeElement)) return;
        if (runUndo()) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    onCleanup(() => window.removeEventListener("keydown", onGlobalKey));
  });

  /* Keyboard stops: single Tab stop inside the list, arrows move across items and shelves. */
  const stops = createMemo(() => {
    if (railGrouped()) {
      const g = grouped();
      return [
        ...g.groups.flatMap((grp) => [
          `project:${grp.project.id}`,
          ...(isOpen(grp.project.id)
            ? [
                ...rowsOf(grp).map((t) => t.id),
                ...(rowsOf(grp).length < grp.threads.length || canShowFewer(grp)
                  ? [`more:${grp.project.id}`]
                  : []),
              ]
            : []),
        ]),
        ...(g.snoozed.length > 0 ? ["snoozed"] : []),
        ...(showsSnoozed() ? g.snoozed.map((t) => t.id) : []),
        ...(g.settled.length > 0 ? ["settled"] : []),
        ...(showsSettled() ? g.settled.map((t) => t.id) : []),
        ...g.archived.map((t) => t.id),
        ...(g.earlier.length > 0 ? [EARLIER] : []),
        ...(showsEarlier() ? g.earlier.map((t) => t.id) : []),
      ];
    }
    const f = flat();
    return [
      ...f.drafts.map((t) => t.id),
      ...f.pinned.map((t) => t.id),
      ...f.active.map((t) => t.id),
      ...(f.working.length > 0 ? ["working"] : []),
      ...(showsWorking() ? f.working.map((t) => t.id) : []),
      ...(f.snoozed.length > 0 ? ["snoozed"] : []),
      ...(showsSnoozed() ? f.snoozed.map((t) => t.id) : []),
      ...(f.earlier.length > 0 ? [EARLIER] : []),
      ...(showsEarlier() ? f.earlier.map((t) => t.id) : []),
      ...(f.settled.length > 0 ? ["settled"] : []),
      ...(showsSettled() ? f.settled.map((t) => t.id) : []),
      ...f.archived.map((t) => t.id),
    ];
  });

  const [last, setLast] = createSignal<string | null>(null);
  const stop = createMemo(() => {
    const all = stops();
    return [last(), threadId()].find((id) => id !== null && all.includes(id)) ?? all[0];
  });
  createEffect(on(threadId, (id) => setLast(id), { defer: true }));

  const walk = (e: KeyboardEvent) => {
    const navKey = (e.target as Element).closest<HTMLElement>("[data-nav]")?.dataset.nav;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || navKey === undefined) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const expand = e.key === "ArrowRight";
      if (navKey === "working") {
        e.preventDefault();
        setWorkingOpen(expand);
        return;
      }
      if (navKey === "snoozed") {
        e.preventDefault();
        setSnoozedOpen(expand);
        return;
      }
      if (navKey === "settled") {
        e.preventDefault();
        setSettledOpen(expand);
        return;
      }
      if (navKey === EARLIER) {
        e.preventDefault();
        setEarlierOpen(expand);
        return;
      }
    }
    const all = stops();
    const at = all.indexOf(navKey);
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

  const inProject = (target: Workspace, then: () => unknown) =>
    attempt(`Couldn't open ${target.name}`, async () => {
      if (workspace()?.id !== target.id) {
        await props.shell.actions.openWorkspace(target);
        goToLayout("build");
      }
      showTalk();
      await then();
    });

  const startInDefaultProject = () => {
    const scope = projectScope();
    const target =
      (scope.size === 1 ? projects().find((p) => scope.has(p.id)) : workspace()) ?? projects()[0];
    if (target) void props.shell.askAfter(() => inProject(target, newThread));
  };

  const start = (target: Workspace) =>
    void props.shell.askAfter(() => inProject(target, newThread));

  const open = (t: ThreadSummary, e?: MouseEvent) => {
    if (e && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(t.id)) next.delete(t.id);
        else next.add(t.id);
        return next;
      });
      setSelectionAnchor(t.id);
      return;
    }
    if (e?.shiftKey) {
      e.preventDefault();
      const rows = visibleRows();
      const anchor = selectionAnchor() ?? threadId();
      const fromIdx = anchor ? rows.findIndex((r) => r.id === anchor) : -1;
      const toIdx = rows.findIndex((r) => r.id === t.id);
      if (fromIdx >= 0 && toIdx >= 0) {
        const [lo, hi] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
        setSelected(new Set(rows.slice(lo, hi + 1).map((r) => r.id)));
        return;
      }
    }
    if (selected().size > 0) clearSelection();
    const target = projectById().get(t.workspaceId);
    if (!target) return;
    void inProject(target, () => openThread(t.id));
    if (props.width === null) focusComposer();
  };

  const openRowMenu = (at: MouseEvent | HTMLElement, t: ThreadSummary) => {
    const sel = selected();
    if (sel.size > 1 && sel.has(t.id)) {
      actions.bulkMenu(at, selectedThreads(), clearSelection);
      return;
    }
    actions.menu(at, t);
  };

  /* Press-and-drag Settle / Wake / Restore sweep ----------------------- */
  const startSweep = (startThread: ThreadSummary, action: SweepAction, down: PointerEvent) => {
    if (down.button !== 0 || !down.isPrimary) return;
    const startY = down.clientY;
    let active = false;
    const swept = new Set<string>([startThread.id]);

    const threadAtY = (y: number): string | null => {
      const el = document.elementFromPoint(down.clientX, y)?.closest<HTMLElement>("[data-thread]");
      return el?.dataset.thread ?? null;
    };

    const move = (e: PointerEvent) => {
      if (!active && Math.abs(e.clientY - startY) < 8) return;
      if (!active) {
        active = true;
        hideHoverCard();
        setSweep({ action, ids: new Set(swept) });
      }
      e.preventDefault();
      const hit = threadAtY(e.clientY);
      if (hit && !swept.has(hit)) {
        swept.add(hit);
        setSweep({ action, ids: new Set(swept) });
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", onKey, true);
      setSweep(null);
    };

    const cancel = () => cleanup();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };

    const up = () => {
      const didSweep = active && swept.size > 1;
      const ids = [...swept];
      cleanup();
      if (!didSweep) return;
      // Suppress the trailing click on the button so the first row isn't settled twice.
      const swallow = (ev: Event) => ev.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      const byId = new Map(threads().map((t) => [t.id, t]));
      const targets = ids.map((id) => byId.get(id)).filter((t): t is ThreadSummary => !!t);
      if (action === "wake") {
        void Promise.all(targets.map((t) => wakeThread(t, true))).then(() => {
          showToast(`Woke ${targets.length} conversations`);
        });
      } else {
        void bulkMark(targets, action);
      }
    };

    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", onKey, true);
  };

  /* Pointer drag-to-reorder & pin between Pinned / Active / Settled ---- */
  const startRowDrag = (t: ThreadSummary, section: "pinned" | "active", down: PointerEvent) => {
    if (railGrouped() || down.button !== 0 || !down.isPrimary || actions.renaming()) return;
    if ((down.target as HTMLElement).closest(".rl-hover-actions, input")) return;
    const startX = down.clientX;
    const startY = down.clientY;
    let started = false;

    let composerBox: HTMLElement | null = null;
    const clearComposerDrop = () => {
      composerBox?.removeAttribute("data-thread-drop");
      composerBox = null;
    };

    const hitTarget = (
      x: number,
      y: number,
    ): Pick<DragState, "overId" | "overEdge" | "overSection"> => {
      const el = document.elementFromPoint(x, y);
      const box = el?.closest<HTMLElement>(".bc-box") ?? null;
      if (box && t.id !== threadId()) {
        if (composerBox !== box) {
          clearComposerDrop();
          composerBox = box;
          composerBox.setAttribute("data-thread-drop", "");
        }
        return { overId: null, overEdge: "before", overSection: "composer" };
      }
      clearComposerDrop();
      const settledDrop = el?.closest<HTMLElement>("[data-drop-section='settled']");
      if (settledDrop) return { overId: null, overEdge: "before", overSection: "settled" };
      const pinnedDrop = el?.closest<HTMLElement>("[data-drop-section='pinned']");
      const rowBtn = el?.closest<HTMLElement>("[data-thread]");
      if (rowBtn?.dataset.thread) {
        const overId = rowBtn.dataset.thread;
        const rect = rowBtn.getBoundingClientRect();
        const overEdge: "before" | "after" = y < rect.top + rect.height / 2 ? "before" : "after";
        const rowSection = rowBtn.closest<HTMLElement>("[data-drop-section]")?.dataset
          .dropSection as "pinned" | "active" | "settled" | undefined;
        return { overId, overEdge, overSection: rowSection ?? section };
      }
      if (pinnedDrop) return { overId: null, overEdge: "before", overSection: "pinned" };
      return { overId: null, overEdge: "before", overSection: null };
    };

    const move = (e: PointerEvent) => {
      if (!started) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 7) return;
        started = true;
        hideHoverCard();
      }
      e.preventDefault();
      const target = hitTarget(e.clientX, e.clientY);
      setDrag({ threadId: t.id, sourceSection: section, ...target });
    };

    const cleanup = () => {
      clearComposerDrop();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", onKey, true);
      setDrag(null);
    };

    const cancel = () => cleanup();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };

    const up = () => {
      const current = drag();
      cleanup();
      if (!started || !current?.overSection) return;
      // Swallow trailing click so a drag doesn't switch threads.
      const swallow = (ev: Event) => ev.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });

      if (current.overSection === "composer") {
        void attempt("Couldn't mention that conversation", async () => {
          const loaded = await call("thread_open", {
            threadId: t.id,
            workspaceId: t.workspaceId,
          });
          const item = talkItem(loaded.thread, loaded.runs);
          const token = nameOf(item);
          if (!token) return;
          addContext(item);
          const nowText = conversation.open?.draft.text ?? conversation.loose.build.text;
          const sep = nowText && !/\s$/.test(nowText) ? " " : "";
          patchDraft({ text: `${nowText}${sep}${token} ` });
          focusComposer();
        });
        return;
      }

      if (current.overSection === "settled") {
        void markThread(t, "settle");
        return;
      }
      const targetList = (current.overSection === "pinned" ? flat().pinned : flat().active)
        .map((item) => item.id)
        .filter((id) => id !== t.id);

      let insertAt = targetList.length;
      if (current.overId && current.overId !== t.id) {
        const idx = targetList.indexOf(current.overId);
        if (idx >= 0) insertAt = current.overEdge === "before" ? idx : idx + 1;
      } else if (current.overSection === "pinned") {
        insertAt = 0;
      }
      targetList.splice(insertAt, 0, t.id);

      const pinChanged = current.overSection !== current.sourceSection;
      void attempt("Couldn't reorder conversations", async () => {
        await call("thread_reorder", {
          threadIds: targetList,
          pin: pinChanged ? { threadId: t.id, pinned: current.overSection === "pinned" } : null,
        });
        await refreshAll();
      });
    };

    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", onKey, true);
  };

  const handleFileDrop = (t: ThreadSummary, files: File[]) => {
    const target = projectById().get(t.workspaceId);
    if (!target) return;
    void inProject(target, async () => {
      await openThread(t.id);
      await addFiles(files);
      focusComposer();
    });
  };

  const discardDraftThread = (t: ThreadSummary) => {
    void attempt("Couldn't discard draft", async () => {
      if (threadId() === t.id) await newThread();
      await call("thread_delete", { threadId: t.id });
      await refreshAll();
    });
  };

  const renderRow = (
    t: ThreadSummary,
    opts: {
      variant: "card" | "slim";
      section?: "pinned" | "active" | "working" | "snoozed" | "settled" | "earlier" | "archived";
    },
  ) => {
    const project = () => projectById().get(t.workspaceId);
    const snoozed = () => isSnoozed(t, now());
    const sweepState = () => sweep();
    const dragState = () => drag();
    const sweepLabel = () => {
      const s = sweepState();
      if (s?.ids.has(t.id)) {
        return s.action === "settle" ? "Settle" : s.action === "wake" ? "Wake" : "Restore";
      }
      const d = dragState();
      if (d && d.threadId === t.id && d.overSection && d.overSection !== d.sourceSection) {
        return d.overSection === "pinned"
          ? "Pin"
          : d.overSection === "settled"
            ? "Settle"
            : d.overSection === "composer"
              ? "Mention"
              : "Unpin";
      }
      return null;
    };
    const dropEdge = () => {
      const d = dragState();
      if (!d || d.overId !== t.id || d.threadId === t.id) return null;
      return d.overEdge;
    };
    const rowAction = () =>
      t.settled || t.archived
        ? { label: "Restore", icon: "reload" as const, run: () => void markThread(t, "restore") }
        : t.temporary || !t.state
          ? null
          : { label: "Settle", icon: "check" as const, run: () => void markThread(t, "settle") };
    const sweepAction = (): SweepAction =>
      snoozed() ? "wake" : t.settled || t.archived ? "restore" : "settle";
    const canDrag = opts.section === "pinned" || opts.section === "active";

    return (
      <ThreadRow
        thread={t}
        state={state(t)}
        now={now()}
        liveNow={liveNow()}
        current={t.id === threadId()}
        selected={selected().has(t.id)}
        reachable={stop() === t.id}
        variant={opts.variant}
        project={project()}
        from={from(t)}
        renaming={actions.renaming() === t.id}
        onRenamed={(title) => actions.renamed(t, title)}
        onStartRename={() => actions.key(new KeyboardEvent("keydown", { key: "F2" }), t)}
        action={rowAction()}
        onOpen={(e) => open(t, e)}
        onMenu={(at) => openRowMenu(at, t)}
        onKey={(e) => actions.key(e, t)}
        onFocus={() => setLast(t.id)}
        onSnooze={(until) => void snoozeThread(t, until)}
        onCustomSnooze={() => actions.openCustomSnooze([t])}
        onWake={() => void wakeThread(t)}
        onUnpin={() => void markThread(t, "unpin")}
        onSweepStart={(e) => startSweep(t, sweepAction(), e)}
        badge={sweepLabel()}
        draggable={canDrag}
        dragging={dragState()?.threadId === t.id}
        dropEdge={dropEdge()}
        onRowPointerDown={(e) => {
          if (opts.section === "pinned" || opts.section === "active") {
            startRowDrag(t, opts.section, e);
          }
        }}
        onFileDrop={(files) => handleFileDrop(t, files)}
        jumpHint={jumpMap().get(t.id) ?? null}
        hoverSide={hoverSide()}
      />
    );
  };

  const FlatList = (list: {
    label: string;
    threads: ThreadSummary[];
    variant: "card" | "slim";
    section: "pinned" | "active" | "working" | "snoozed" | "settled" | "earlier" | "archived";
  }) => {
    let ul!: HTMLUListElement;
    useListMotion(() => ul);
    return (
      <ul
        ref={ul}
        class="bw-threads rl-list"
        aria-label={list.label}
        data-drop-section={
          list.section === "pinned" || list.section === "active" || list.section === "settled"
            ? list.section
            : undefined
        }
      >
        <For each={list.threads}>
          {(t) => renderRow(t, { variant: list.variant, section: list.section })}
        </For>
      </ul>
    );
  };

  return (
    <nav
      ref={navEl}
      id="nagi-rail"
      class="sb bw-rail rl-rail"
      aria-label="Conversations"
      data-region="rail"
      style={props.width === null ? undefined : { width: `${props.width}px` }}
    >
      {/* Top search, filter & new thread header — matches T3's compact bar */}
      <div class="rl-header">
        <div class="rl-search">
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
                scroller.querySelector<HTMLElement>("[data-nav]")?.focus();
              }
            }}
          />
          <Show when={search()}>
            <button
              type="button"
              class="rl-search-clear"
              aria-label="Clear search"
              onClick={() => setSearch("")}
            >
              <Icon name="close" size={12} />
            </button>
          </Show>
        </div>

        <RailFilterMenu
          projects={projects().filter((p) => !isBrowsing(p))}
          onAddProject={() => setAddProjectOpen(true)}
          onProjectSettings={(p) => setSettingsProject(p)}
        />

        <button
          type="button"
          class="rl-icon-btn rl-new-btn"
          aria-label="New conversation"
          title="New conversation"
          aria-current={threadId() ? undefined : "page"}
          onClick={startInDefaultProject}
        >
          <Icon name="compose" size={15} />
        </button>
      </div>

      {/* Active filter chips when scoped to projects or non-default filter */}
      <Show when={projectScope().size > 0 || filter() !== "mode"}>
        <div class="rl-active-filters">
          <For each={projects().filter((p) => projectScope().has(p.id))}>
            {(proj) => (
              <button
                type="button"
                class="rl-active-pill"
                onClick={() => {
                  const next = new Set(projectScope());
                  next.delete(proj.id);
                  setProjectScope(next);
                }}
              >
                <ProjectTile project={proj} small />
                <span>{proj.name}</span>
                <Icon name="close" size={11} />
              </button>
            )}
          </For>
          <Show when={filter() !== "mode"}>
            <button type="button" class="rl-active-pill" onClick={() => chooseFilter("mode")}>
              <span>{filter() === "all" ? "All conversations" : filterName(filter())}</span>
              <Icon name="close" size={11} />
            </button>
          </Show>
        </div>
      </Show>

      {/* Main scrollable thread list */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: hears keyboard navigation from rows */}
      <div ref={scroller} class="sb-scroll rl-scroll" onKeyDown={walk} onScroll={hideHoverCard}>
        {/* Background Git clone progress rows */}
        <Show when={clones().length > 0}>
          <ul class="rl-list rl-clones" aria-label="Cloning projects">
            <For each={clones()}>
              {(job) => (
                <li class="rl-clone-row" data-status={job.status}>
                  <span class="rl-clone-head">
                    <Icon name={job.status === "cloning" ? "reload" : "alert"} size={13} />
                    <strong class="rl-clone-name" dir="auto">
                      {job.name}
                    </strong>
                    <span class="rl-clone-state">
                      {job.status === "cloning" ? "Cloning…" : "Failed"}
                    </span>
                  </span>
                  <Show when={job.status === "cloning"}>
                    <input
                      type="text"
                      class="rl-clone-draft"
                      aria-label={`First message for ${job.name}`}
                      placeholder="Write first message while cloning…"
                      value={job.firstMessage ?? ""}
                      onInput={(e) => setCloneMessage(job.id, e.currentTarget.value)}
                    />
                  </Show>
                  <Show when={job.error}>{(err) => <span class="rl-clone-err">{err()}</span>}</Show>
                  <Show when={job.status === "failed"}>
                    <span class="rl-clone-actions">
                      <button
                        type="button"
                        class="rl-link-btn"
                        onClick={() => retryClone(job.id, onCloneReady)}
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        class="rl-link-btn"
                        onClick={() => dismissClone(job.id)}
                      >
                        Dismiss
                      </button>
                    </span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>

        {/* Unsent draft rows */}
        <Show when={looseDraftPreview() || (!railGrouped() && flat().drafts.length > 0)}>
          <ul class="rl-list rl-drafts" aria-label="Unsent drafts">
            <Show when={looseDraftPreview()}>
              {(draft) => (
                <li class="sb-row rl-row rl-draft-row" data-current="">
                  <button type="button" class="rl-row-main rl-draft-main" onClick={focusComposer}>
                    <span class="rl-line-top">
                      <span class="rl-top-left">
                        <Icon name="compose" size={12} />
                        <ProjectTile project={draft().project} small />
                        <span class="rl-proj-name" dir="auto">
                          {draft().project.name}
                        </span>
                      </span>
                    </span>
                    <span class="rl-title" dir="auto">
                      {draft().preview}
                    </span>
                  </button>
                  <span class="rl-hover-actions">
                    <button
                      type="button"
                      class="rl-action-icon"
                      aria-label="Discard draft"
                      title="Discard draft"
                      onClick={(e) => {
                        e.stopPropagation();
                        patchDraft({ text: "" });
                      }}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </span>
                </li>
              )}
            </Show>
            <Show when={!railGrouped()}>
              <For each={flat().drafts}>
                {(t) => {
                  const proj = () => projectById().get(t.workspaceId);
                  return (
                    <li
                      class="sb-row rl-row rl-draft-row"
                      data-current={t.id === threadId() ? "" : undefined}
                    >
                      <button
                        type="button"
                        class="rl-row-main rl-draft-main"
                        data-nav={t.id}
                        data-thread={t.id}
                        tabIndex={stop() === t.id ? 0 : -1}
                        onClick={(e) => open(t, e)}
                        onContextMenu={(e) => openRowMenu(e, t)}
                        onFocus={() => setLast(t.id)}
                      >
                        <span class="rl-line-top">
                          <span class="rl-top-left">
                            <Icon name="compose" size={12} />
                            <Show when={proj()}>{(p) => <ProjectTile project={p()} small />}</Show>
                            <Show when={proj()}>
                              {(p) => (
                                <span class="rl-proj-name" dir="auto">
                                  {p().name}
                                </span>
                              )}
                            </Show>
                          </span>
                        </span>
                        <span class="rl-title" dir="auto">
                          {t.draftText ?? t.title}
                        </span>
                      </button>
                      <span class="rl-hover-actions">
                        <button
                          type="button"
                          class="rl-action-icon"
                          aria-label={`Discard draft ${t.title}`}
                          title="Discard draft"
                          onClick={(e) => {
                            e.stopPropagation();
                            discardDraftThread(t);
                          }}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      </span>
                    </li>
                  );
                }}
              </For>
            </Show>
          </ul>
        </Show>

        {/* Main body: Flat T3 list (default) OR Grouped by project */}
        <Show
          when={!railGrouped()}
          fallback={
            <div class="rl-main-list">
              <For each={grouped().groups.map((g) => g.project.id)}>
                {(id) => {
                  const group = () =>
                    grouped().groups.find((g) => g.project.id === id) as RailGroup;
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
                        onOpenProject={() => setAddProjectOpen(true)}
                        onSettings={(p) => setSettingsProject(p)}
                        onMore={() => setAll(id, true)}
                        onFewer={canShowFewer(group()) ? () => setAll(id, false) : null}
                        actions={props.shell.actions}
                        nothing={
                          filter() === "mode" ? "Nothing from Build yet." : "No conversations yet."
                        }
                      >
                        {(t) =>
                          renderRow(t, { variant: "card", section: t.pinned ? "pinned" : "active" })
                        }
                      </ProjectGroup>
                    </Show>
                  );
                }}
              </For>
            </div>
          }
        >
          <div class="rl-main-list">
            {/* Pinned section (or drop zone while dragging an active row) */}
            <Show when={flat().pinned.length > 0 || drag()?.sourceSection === "active"}>
              <section
                class="rl-section"
                data-drop-section="pinned"
                data-drop-active={drag()?.overSection === "pinned" ? "" : undefined}
              >
                <div class="rl-section-divider">
                  <span>Pinned</span>
                  <span class="rl-divider-line" aria-hidden="true" />
                </div>
                <Show
                  when={flat().pinned.length > 0}
                  fallback={<div class="rl-drop-hint">Drop here to pin</div>}
                >
                  <FlatList
                    label="Pinned conversations"
                    threads={flat().pinned}
                    variant="card"
                    section="pinned"
                  />
                </Show>
              </section>
            </Show>

            {/* Named thread groups with icon */}
            <For each={groupedActive().sections}>
              {({ group, threads: members }) => {
                const iconName = () =>
                  GROUP_ICON_SET.has(group.icon) ? (group.icon as IconName) : "folder";
                return (
                  <section class="rl-section rl-group-section">
                    <div class="rl-group-head">
                      <button
                        type="button"
                        class="rl-group-main"
                        aria-expanded={!group.collapsed}
                        onClick={() => void updateGroup(group.id, { collapsed: !group.collapsed })}
                      >
                        <Icon name={iconName()} size={13} />
                        <span class="rl-group-name" dir="auto">
                          {group.name}
                        </span>
                        <span class="rl-shelf-count">{members.length}</span>
                        <Icon name={group.collapsed ? "right" : "down"} size={11} />
                      </button>
                      <IconButton
                        icon="more"
                        size={13}
                        label={`Group ${group.name} actions`}
                        onClick={(e) =>
                          openMenu(
                            e.currentTarget,
                            group.name,
                            [
                              {
                                label: "Edit group…",
                                icon: "edit",
                                onSelect: () => setEditingGroup(group),
                              },
                              {
                                label: "Delete group",
                                icon: "trash",
                                danger: true,
                                onSelect: () => void deleteGroup(group.id),
                              },
                            ],
                            "end",
                          )
                        }
                      />
                    </div>
                    <Show when={!group.collapsed && members.length > 0}>
                      <FlatList
                        label={group.name}
                        threads={members}
                        variant="card"
                        section="active"
                      />
                    </Show>
                  </section>
                );
              }}
            </For>

            {/* Active flat list (ungrouped) */}
            <Show when={groupedActive().rest.length > 0}>
              <section class="rl-section" data-drop-section="active">
                <FlatList
                  label="Active conversations"
                  threads={groupedActive().rest}
                  variant="card"
                  section="active"
                />
              </section>
            </Show>

            <Show when={rail.ready && totalCount() === 0}>
              <p class="sb-empty rl-empty" role="status">
                {searching() ? NOTHING.all : NOTHING[filter()]}
              </p>
            </Show>
          </div>
        </Show>

        {/* Bottom shelves: Working, Snoozed, Earlier, Settled, Archived */}
        <div class="rl-shelves">
          <Show when={!railGrouped() && flat().working.length > 0}>
            <section class="rl-shelf">
              <button
                type="button"
                class="rl-shelf-head"
                data-nav="working"
                aria-expanded={showsWorking()}
                tabIndex={stop() === "working" ? 0 : -1}
                onClick={() => setWorkingOpen((v) => !v)}
                onFocus={() => setLast("working")}
              >
                <span class="rl-shelf-label">Working</span>
                <span class="rl-shelf-meta">
                  <span class="rl-shelf-count">{flat().working.length}</span>
                  <Icon name={showsWorking() ? "down" : "right"} size={12} />
                </span>
              </button>
              <Show when={showsWorking()}>
                <FlatList
                  label="Working conversations"
                  threads={flat().working}
                  variant="card"
                  section="working"
                />
              </Show>
            </section>
          </Show>

          <Show when={(railGrouped() ? grouped().snoozed : flat().snoozed).length > 0}>
            <section class="rl-shelf">
              <button
                type="button"
                class="rl-shelf-head"
                data-nav="snoozed"
                aria-expanded={showsSnoozed()}
                tabIndex={stop() === "snoozed" ? 0 : -1}
                onClick={() => setSnoozedOpen((v) => !v)}
                onFocus={() => setLast("snoozed")}
              >
                <span class="rl-shelf-label">Snoozed</span>
                <span class="rl-shelf-meta">
                  <span class="rl-shelf-count">
                    {(railGrouped() ? grouped().snoozed : flat().snoozed).length}
                  </span>
                  <Icon name={showsSnoozed() ? "down" : "right"} size={12} />
                </span>
              </button>
              <Show when={showsSnoozed()}>
                <FlatList
                  label="Snoozed conversations"
                  threads={railGrouped() ? grouped().snoozed : flat().snoozed}
                  variant="card"
                  section="snoozed"
                />
              </Show>
            </section>
          </Show>

          <Show when={(railGrouped() ? grouped().earlier : flat().earlier).length > 0}>
            <section class="rl-shelf">
              <button
                type="button"
                class="rl-shelf-head"
                data-nav={EARLIER}
                aria-expanded={showsEarlier()}
                title="From before Browse, Research and Build had lists of their own"
                tabIndex={stop() === EARLIER ? 0 : -1}
                onClick={() => setEarlierOpen((v) => !v)}
                onFocus={() => setLast(EARLIER)}
              >
                <span class="rl-shelf-label">Earlier</span>
                <span class="rl-shelf-meta">
                  <span class="rl-shelf-count">
                    {(railGrouped() ? grouped().earlier : flat().earlier).length}
                  </span>
                  <Icon name={showsEarlier() ? "down" : "right"} size={12} />
                </span>
              </button>
              <Show when={showsEarlier()}>
                <FlatList
                  label="Earlier conversations"
                  threads={railGrouped() ? grouped().earlier : flat().earlier}
                  variant="slim"
                  section="earlier"
                />
              </Show>
            </section>
          </Show>

          <section
            class="rl-shelf"
            data-drop-section="settled"
            data-drop-active={drag()?.overSection === "settled" ? "" : undefined}
          >
            <button
              type="button"
              class="rl-shelf-head"
              data-nav="settled"
              aria-expanded={
                (railGrouped() ? grouped().settled : flat().settled).length > 0
                  ? showsSettled()
                  : undefined
              }
              tabIndex={stop() === "settled" ? 0 : -1}
              onClick={() => {
                if ((railGrouped() ? grouped().settled : flat().settled).length > 0) {
                  setSettledOpen((v) => !v);
                }
              }}
              onFocus={() => setLast("settled")}
            >
              <span class="rl-shelf-label">Settled</span>
              <span class="rl-shelf-meta">
                <span class="rl-shelf-count">
                  {(railGrouped() ? grouped().settled : flat().settled).length}
                </span>
                <Show when={(railGrouped() ? grouped().settled : flat().settled).length > 0}>
                  <Icon name={showsSettled() ? "down" : "right"} size={12} />
                </Show>
              </span>
            </button>
            <Show
              when={
                showsSettled() && (railGrouped() ? grouped().settled : flat().settled).length > 0
              }
            >
              <FlatList
                label="Settled conversations"
                threads={railGrouped() ? grouped().settled : flat().settled}
                variant="slim"
                section="settled"
              />
            </Show>
          </section>

          <Show when={(railGrouped() ? grouped().archived : flat().archived).length > 0}>
            <section class="rl-shelf">
              <div class="rl-shelf-head rl-shelf-static">
                <span class="rl-shelf-label">Archived</span>
                <span class="rl-shelf-meta">
                  <span class="rl-shelf-count">
                    {(railGrouped() ? grouped().archived : flat().archived).length}
                  </span>
                </span>
              </div>
              <FlatList
                label="Archived conversations"
                threads={railGrouped() ? grouped().archived : flat().archived}
                variant="slim"
                section="archived"
              />
            </section>
          </Show>
        </div>
      </div>

      {/* Multi-select bulk action bar */}
      <Show when={selected().size > 1}>
        <div class="rl-bulk-bar" role="toolbar" aria-label="Selected conversations">
          <span class="rl-bulk-count">{selected().size} selected</span>
          <div class="rl-bulk-actions">
            <IconButton
              icon="check"
              size={14}
              label="Settle selected"
              onClick={() => {
                void bulkMark(selectedThreads(), "settle");
                clearSelection();
              }}
            />
            <IconButton
              icon="clock"
              size={14}
              label="Snooze selected"
              onClick={() => actions.openCustomSnooze(selectedThreads())}
            />
            <IconButton
              icon="trash"
              size={14}
              label="Delete selected"
              onClick={() => {
                actions.askDelete(selectedThreads());
                clearSelection();
              }}
            />
            <IconButton icon="close" size={14} label="Clear selection" onClick={clearSelection} />
          </div>
        </div>
      </Show>

      <actions.Confirm />
      <AddProjectDialog
        open={addProjectOpen()}
        onClose={() => setAddProjectOpen(false)}
        onOpenLocal={() => void props.shell.openFolder()}
        onReady={onCloneReady}
      />
      <ProjectSettingsDialog project={settingsProject()} onClose={() => setSettingsProject(null)} />
      <ThreadGroupDialog
        open={editingGroup() !== null}
        editing={editingGroup()}
        onClose={() => setEditingGroup(null)}
        onSave={async (name, icon) => {
          const g = editingGroup();
          if (g) await updateGroup(g.id, { name, icon });
        }}
      />
      <ThreadHoverCardHost />

      {/* Footer: Settings + Mode switch */}
      <TasksLine />
      <Player
        actions={props.shell.actions}
        onSelectTab={(id) => {
          goToLayout("browse");
          props.shell.selectTab(id);
        }}
      />
      <div class="sb-foot rl-foot">
        <IconButton
          icon="settings"
          size={15}
          label="Settings"
          onClick={() => props.shell.openSettings()}
        />
        <ModeSwitch />
      </div>
    </nav>
  );
}

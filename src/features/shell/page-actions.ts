/**
 * What the person can do with the page in front of them. The palette, the
 * page's own context menu and the conversation's menu all come here. Every
 * action only prepares a message; the person sends it.
 */
import { createSignal } from "solid-js";
import { previewTabId, runtime, session, tabs, workspace } from "../../lib/app-state";
import type { Handoff } from "../../lib/commands/handoffs";
import type { Tab, Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { elsewhere } from "../../lib/windows";
import { showToast } from "../../ui";
import {
  askAbout,
  briefFrom,
  comparePages,
  focusComposer,
  onPages,
  type PageQuestion,
  replyText,
  runs,
  samePage,
  setNotice,
} from "../conversation";
import { pageIntoBuild } from "../handoff/into-build";
import { handoffs } from "../handoff/state";
import { openPage } from "../notebook";
import { newBuild } from "../t3";
import { continueIn, enterProject, openTalk, openTalkOf } from "./between";
import { attempt } from "./data";
import { askProjectForBuild } from "./move";
import { goToBuild, goToLayout, showInBuild } from "./navigate";
import { sortTabs } from "./reorder";
import { NEW_TAB } from "./sites";
import type { ShellActions } from "./types";
import {
  focusedTabId,
  openPanels,
  setFocusedSide,
  setPanelOpen,
  showNotebook,
  showPanel,
} from "./view";
import { isBrowsing } from "./workspaces";

const urlOf = (t: Tab) => runtime[t.id]?.url ?? t.url;

let run: ((tabId: string, what: PageQuestion) => void) | null = null;
/** Runs what was chosen from a page's own context menu, which had the keyboard. */
export function runPageAction({ tabId, action }: { tabId: string; action: PageQuestion }): void {
  if (!run || (tabId !== previewTabId() && !tabs.some((t) => t.id === tabId))) return;
  void call("browser_focus_ui").catch(() => {});
  run(tabId, action);
}

export function createPageActions(shell: {
  actions: () => ShellActions;
  /** Brings the conversation into view with the message box ready. */
  askNagi: () => void;
  /** Asks whether a project may run things. */
  trust: (project: Workspace) => void;
  openFolder: () => void;
  openSample: () => void;
}) {
  const [choosing, setChoosing] = createSignal(false);

  /** The page on screen, or null on a new tab and in Build without Browser or a live Preview. */
  const inBuild = () => session.layout === "build" && newBuild();
  const tabId = () => {
    if (session.layout === "build" && !inBuild()) {
      if (session.buildTool === "preview") return previewTabId();
      if (session.buildTool !== "browser") return null;
    }
    const tab = tabs.find((t) => t.id === focusedTabId());
    return tab && urlOf(tab) !== NEW_TAB ? tab.id : null;
  };
  /** Other open pages. A second tab with the same address has nothing to add. */
  const others = () => {
    const here = tabs.find((t) => t.id === tabId());
    // Nagi's own conversation compares pages, and it is not on screen in Build.
    if (!here || inBuild()) return [];
    return sortTabs(tabs).filter(
      (t) => t.id !== here.id && urlOf(t) !== NEW_TAB && !samePage(urlOf(t), urlOf(here)),
    );
  };

  /** Shows the conversation first, so the person sees at once where the page is going. */
  const prepare = async (work: () => ReturnType<typeof askAbout>) => {
    const from = workspace()?.id;
    shell.askNagi();
    const result = await work();
    if (result !== "left" || workspace()?.id === from) return;
    // The conversation may not be on screen in the project that is open now.
    setNotice(null);
    showToast("The page was not added, because you left its project while Nagi was reading it.");
  };
  const ask = (what: PageQuestion, id = tabId()) => {
    if (!id) return;
    if (id === session.splitTabId) setFocusedSide("side");
    else if (id === session.activeTabId) setFocusedSide("main");
    // Next to Build the page goes to the agent that is there.
    if (inBuild()) return void pageIntoBuild(id, what);
    void prepare(() => askAbout(id, what));
  };
  run = (id, what) => ask(what, id);

  const compare = (ids: string[]) => {
    setChoosing(false);
    const here = tabId();
    if (here && ids.length) void prepare(() => comparePages([here, ...ids]));
  };

  const keep = () => {
    const id = tabId();
    if (id) void attempt("Couldn't keep that passage", () => shell.actions().keepSelection(id));
  };

  /**
   * A Build conversation with the last answer as its request. Nothing is sent. Building
   * needs a project, so without one it asks for that first.
   */
  const buildFromAnswer = () => {
    const last = runs().at(-1);
    const answer = last?.mode === "ask" && last.state === "done" && !last.target && last;
    const items = answer && replyText(answer) ? [briefFrom(answer)] : [];
    if (items.length) return void import("../handoff/start").then((s) => s.buildFrom(items));
    if (isBrowsing(workspace())) return askProjectForBuild(items);
    goToBuild(focusComposer);
  };

  /** Where the work is: its research, with the report once there is one, or its Build conversation. */
  const openHandoff = (item: Handoff) => {
    const { serviceId } = item.detail;
    if (item.kind === "build" && serviceId) {
      return void attempt("Couldn't open the build", () =>
        showInBuild(serviceId, () =>
          enterProject({ id: serviceId, workspaceId: item.workspaceId }, shell.actions()),
        ),
      );
    }
    if (!item.threadId) return;
    const talk = { id: item.threadId, workspaceId: item.workspaceId };
    if (item.kind === "build") return void continueIn(talk, "build", shell.actions());
    const { researchId, workspaceId, detail } = item;
    const there = { kind: "research", researchId, noteId: detail.noteId, workspaceId } as const;
    if (elsewhere("research", there)) return;
    void attempt("Couldn't open the research", async () => {
      await enterProject(talk, shell.actions());
      const { openResearch } = await import("../research/place");
      if (!item.researchId) return;
      if (session.layout !== "research") goToLayout("research");
      await openResearch(item.researchId);
      if (!item.detail.noteId) return showPanel("agent");
      // Overview already renders the latest report page in the middle; do not repeat it beside it.
      const shownInOverview =
        handoffs.findLast((h) => h.researchId === item.researchId && h.detail.noteId)?.detail
          .noteId === item.detail.noteId;
      if (shownInOverview) {
        if (openPanels().includes("notebook")) setPanelOpen("notebook", false);
        return;
      }
      openPage(session.openNotebookId, item.detail.noteId);
      showPanel("notebook");
    });
  };

  onPages({
    openHandoff,
    trust: (project) => shell.trust(project),
    openProject: (project) =>
      attempt(`Couldn't open ${project.name}`, () => shell.actions().openWorkspace(project)),
    openFolder: shell.openFolder,
    openSample: shell.openSample,
    others,
    chooseTabs: () => setChoosing(true),
    continueInBuild: buildFromAnswer,
    openConversation: (thread) => void openTalk(thread, shell.actions()),
    showNote: (note) => {
      const here = note.workspaceId === workspace()?.id;
      showNotebook(here ? { notebookId: note.notebookId, noteId: note.id } : null);
    },
  });

  return {
    tabId,
    others,
    ask,
    keep,
    /** The same conversation, in Build. */
    continueInBuild: () => void continueIn(openTalkOf(), "build", shell.actions()),
    choosing,
    chooseTabs: () => setChoosing(true),
    closeChooser: () => setChoosing(false),
    compare,
  };
}

export type PageActions = ReturnType<typeof createPageActions>;

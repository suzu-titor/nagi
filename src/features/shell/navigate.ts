import { saveSession, session, setSession, tabs, workspace } from "../../lib/app-state";
import type { Layout } from "../../lib/contracts";
import { elsewhere, isAway, say } from "../../lib/windows";
import { showToast } from "../../ui";
import { previewFrom } from "../build";
import { type RevealProblem, setNotice, startTask, takePrepared, threadId } from "../conversation";
import { isNewTo, listThreads, newBuild, openThread } from "../t3";
import type { ShellActions } from "./types";
import {
  carrySidebar,
  type NarrowPane,
  narrowPane,
  openTool,
  setFocusedSide,
  setNarrowPane,
  showBeside,
  showTalk,
  splitSeen,
  uncoverPage,
} from "./view";

/**
 * Each layout has a conversation of its own, which comes back with it. False when another window
 * has it, which comes to the front then, and nothing changes in this one.
 */
export function goToLayout(layout: Layout): boolean {
  if (elsewhere(layout)) return false;
  if (layout !== session.layout) carrySidebar(layout);
  setSession("layout", layout);
  setNarrowPane("document");
  saveSession();
  return true;
}

/**
 * Shows a conversation of the new Build, wherever Build is. Its project is taken as visited, or
 * Build would choose a conversation there by itself and put it in this one's place. `enter` opens
 * the project in between.
 */
export async function showInBuild(
  threadId: string,
  enter?: () => Promise<unknown> | undefined,
): Promise<void> {
  const home = listThreads().find((t) => t.id === threadId)?.workspaceId;
  if (home) isNewTo(home);
  await enter?.();
  goToLayout("build");
  await openThread(threadId);
}

/** Where the person was reading when a page last took over a narrow window. */
let cameFrom: NarrowPane = "agent";

/**
 * Brings a page into view in whatever layout is open: Browse and Research show
 * it beside what is already there, Build opens its Browser tool. A null url
 * means the tab is already open.
 */
export async function showPage(
  url: string | null,
  tabId: string | null,
  actions: Pick<ShellActions, "newTab" | "selectTab">,
): Promise<void> {
  // Browse in a window of its own has the tabs, so the page goes there.
  const away = session.layout === "build" && newBuild() && url !== null;
  if (away && elsewhere("browse", { kind: "page", url })) return;
  // Next to Build, or in Browse when there is no room for both.
  if (session.layout === "build" && newBuild() && !showBeside()) goToLayout("browse");
  const building = session.layout === "build";
  if (building && !newBuild()) openTool("browser");
  else if (!building) {
    uncoverPage();
    if (narrowPane() === "agent" || narrowPane() === "notebook") cameFrom = narrowPane();
    setNarrowPane("document");
  }
  if (url !== null) {
    setFocusedSide("main");
    await actions.newTab(url);
    return;
  }
  if (!tabId) return;
  if (!tabs.some((t) => t.id === tabId)) return say({ kind: "show-tab", id: tabId });
  const beside = !building && splitSeen() && tabId === session.splitTabId;
  // The toolbar, and Escape in the conversation, belong to the page just shown.
  setFocusedSide(beside ? "side" : "main");
  if (!beside && tabId !== session.activeTabId) await actions.selectTab(tabId);
}

const onScreen = (what: string) =>
  [...document.querySelectorAll(what)].some((el) => !el.closest("[hidden]"));

/** The conversation shows a saved passage under its reply, which can be below the fold. */
const scrollToSaved = () =>
  requestAnimationFrame(() => {
    const saved = [...document.querySelectorAll(".cv-sources li[data-open]")];
    saved.find((el) => !el.closest("[hidden]"))?.scrollIntoView({ block: "nearest" });
  });

/**
 * A page that can't show a cited passage may have covered the saved one, in a
 * small window or in Build. Then this says so and leads back to it.
 */
export function missedPassage(why: RevealProblem): void {
  if (onScreen(".cv, .nb-page")) return void scrollToSaved();
  // Short, because a small window leaves little room beside the action.
  const said = { changed: "Page changed", unmarked: "PDF is open", failed: "Page didn't open" };
  showToast(said[why], {
    action: {
      label: "Show saved passage",
      run: () => {
        if (session.layout === "build") showTalk();
        else setNarrowPane(cameFrom);
        scrollToSaved();
      },
    },
  });
}

/** Goes to Build with what was prepared for it and the message box ready. Nothing is sent. */
export function goToBuild(focusComposer: () => void): void {
  if (newBuild()) {
    // What was prepared is looked over first, and starts from there.
    const items = takePrepared();
    if (items.length) void import("../handoff/start").then((s) => s.buildFrom(items));
    else goToLayout("build");
    return;
  }
  if (isAway("build")) {
    const [items, workspaceId] = [takePrepared(), workspace()?.id];
    elsewhere("build", { kind: "build", items, fresh: items.length > 0, workspaceId });
    return;
  }
  if (session.layout !== "build") goToLayout("build");
  showTalk();
  void startTask().catch(() => setNotice("The request could not be prepared. Try again."));
  focusComposer();
}

/** Shows a run's proposed files in Build's preview. The preview says what it shows. */
export function previewProposal(runId: string): void {
  if (elsewhere("build", { kind: "preview", runId, threadId: threadId() })) return;
  if (session.layout !== "build") goToLayout("build");
  openTool("preview");
  void previewFrom(runId);
}

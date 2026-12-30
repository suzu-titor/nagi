/** Does what another of Nagi's windows has asked of this one. */
import { session, workspace, workspaces } from "../../lib/app-state";
import { call } from "../../lib/ipc";
import type { Task } from "../../lib/windows";
import { focusComposer, newThread, openThread, prepareBuild, threadId } from "../conversation";
import { addPage, openToday } from "../notebook/linked";
import { openPage } from "../notebook/pages";
import { openSettings } from "../settings/state";
import { attempt, patchPanels } from "../shell/data";
import { goToBuild, goToLayout, previewProposal } from "../shell/navigate";
import { passAll } from "../shell/rail";
import type { ShellActions } from "../shell/types";
import { arrangement, setPeek, showNotebook, showPanel, showTalk } from "../shell/view";

export const runTask = (task: Task, actions: Pick<ShellActions, "openWorkspace">) =>
  attempt("Couldn't do that here", async () => {
    if (task.kind === "settings") return openSettings(task.category, task.view);
    const { workspaceId } = task;
    if (workspaceId && workspaceId !== workspace()?.id) {
      const known = workspaces().find((w) => w.id === workspaceId);
      await actions.openWorkspace(known ?? (await call("workspace_browsing")));
    }
    if (task.kind === "build") {
      if (task.items.length) prepareBuild(task.items, { fresh: task.fresh });
      else if (task.fresh) await newThread();
      goToBuild(focusComposer);
    } else if (task.kind === "all-conversations") {
      passAll();
      if (arrangement().compact) setPeek("keys");
      else patchPanels({ railOpen: true });
    } else if (task.kind === "conversation") {
      goToLayout(task.mode);
      if (task.threadId) await openThread(task.threadId);
      if (session.layout === "build") showTalk();
      else showPanel("agent");
      focusComposer();
    } else if (task.kind === "preview") {
      if (task.threadId && task.threadId !== threadId()) await openThread(task.threadId);
      previewProposal(task.runId);
    } else if (task.kind === "notebook") {
      if (task.notebookId || task.noteId) openPage(task.notebookId, task.noteId);
      goToLayout("research");
      showNotebook();
    } else if (task.kind === "today" || task.kind === "new-page") {
      goToLayout("research");
      const made = task.kind === "today" ? openToday() : addPage(session.openNotebookId);
      if (await made) showNotebook();
    } else if (task.kind === "research") {
      const place = await import("../research/place");
      if (!task.researchId) return place.goHome();
      goToLayout("research");
      await place.openResearch(task.researchId);
      if (!task.noteId) return showPanel("agent");
      openPage(session.openNotebookId, task.noteId);
      showPanel("notebook");
    } else {
      const { openLive } = await import("../research/collect");
      await openLive(task.url);
    }
  });

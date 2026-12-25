import { createSignal } from "solid-js";
import { openWorkspace, session, workspace } from "../../lib/app-state";
import type { ThreadMark } from "../../lib/commands/threads";
import type { Origin, ThreadSummary } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Dialog, type IconName, type MenuItem, openMenu, showToast } from "../../ui";
import { conversation, keepUnread, newThread, openThread, threadId } from "../conversation";
import { askResearch, continueIn, copyTo, fileUnder, makeTask } from "./between";
import { attempt } from "./data";
import { LAYOUTS } from "./layouts";
import { askMove } from "./move";
import { refreshAll } from "./rail";
import { holdReason, isWorking, type ThreadState, threadState } from "./threads";
import type { ShellActions } from "./types";
import { isBrowsing } from "./workspaces";

/** Saves a new name, then reloads so every surface shows it. */
export async function renameThread(id: string, title: string): Promise<void> {
  await attempt("Couldn't rename the conversation", async () => {
    await call("thread_rename", { threadId: id, title });
    await refreshAll();
    if (threadId() === id) await openThread(id);
  });
}

const PROBLEM: Record<ThreadMark, string> = {
  pin: "Couldn't add it to your favorites",
  unpin: "Couldn't take it out of your favorites",
  settle: "Couldn't settle the conversation",
  archive: "Couldn't archive the conversation",
  restore: "Couldn't restore the conversation",
  seen: "Couldn't mark it as read",
  unread: "Couldn't mark it as unread",
};
const SAID: Partial<Record<ThreadMark, string>> = { settle: "Settled", archive: "Archived" };

/** Marks a conversation. What leaves the list can be brought back from the message about it. */
export async function markThread(t: ThreadSummary, mark: ThreadMark): Promise<void> {
  const reason = holdReason(t, threadState(t, conversation.open));
  if ((mark === "settle" || mark === "archive") && reason) {
    showToast(reason);
    return;
  }
  await attempt(PROBLEM[mark], async () => {
    if (mark === "unread" && threadId() === t.id) keepUnread(t.id);
    await call("thread_mark", { threadId: t.id, mark });
    const said = SAID[mark];
    if (said) {
      const undo = () => void markThread(t, "restore");
      showToast(`${said} “${t.title}”`, { action: { label: "Undo", run: undo } });
    }
    await refreshAll();
  });
}

/** Continuing, copying and filing between Browse, Research and Build. */
function between(
  at: MouseEvent | HTMLElement,
  t: ThreadSummary,
  actions: Pick<ShellActions, "openWorkspace">,
): MenuItem[] {
  /** A menu of its own, so the first one stays short. */
  const next = (label: string, icon: IconName, items: MenuItem[]): MenuItem => ({
    ...{
      label: `${label}…`,
      icon,
      onSelect: () => openMenu(at, label, [{ heading: label }, ...items]),
    },
  });
  const modes = (not: Origin | null, onSelect: (mode: Origin) => void): MenuItem[] =>
    LAYOUTS.filter((l) => l.value !== not).map(({ value, label, icon }) => ({
      ...{ label, icon, onSelect: () => onSelect(value) },
    }));
  return [
    next(
      "Continue in",
      "forward",
      modes(session.layout, (mode) => void continueIn(t, mode, actions)),
    ),
    ...(t.state
      ? [
          next(
            "Copy to",
            "copy",
            modes(null, (mode) => void copyTo(t, mode, actions)),
          ),
        ]
      : []),
    next(
      t.origin ? "Move to" : "File under",
      "folder",
      modes(t.origin, (mode) => void fileUnder(t, mode)),
    ),
    ...(t.state
      ? [
          "separator" as const,
          {
            label: "Start research from this…",
            icon: "research" as const,
            onSelect: () => void askResearch(t, actions),
          },
          {
            label: "Make a Build task",
            icon: "build" as const,
            onSelect: () => void makeTask(t, actions),
          },
        ]
      : []),
    "separator",
  ];
}

/** Renaming, marking, filing and deleting, for the rows of a list. */
export function useThreadActions(list: {
  /** Needed where the list has other projects than the one that is open. */
  actions?: () => Pick<ShellActions, "openWorkspace">;
  root: () => HTMLElement;
  /** As shown, top to bottom. */
  rows: () => ThreadSummary[];
  /** Where the keyboard goes when the last conversation is gone. */
  empty: () => HTMLElement | null | undefined;
}) {
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal<ThreadSummary | null>(null);
  const focusRow = (id: string | undefined) => {
    if (id)
      list
        .root()
        .querySelector<HTMLElement>(`[data-thread="${CSS.escape(id)}"]`)
        ?.focus();
  };
  const state = (t: ThreadSummary): ThreadState => threadState(t, conversation.open);

  const askDelete = (t: ThreadSummary) => {
    const reason = holdReason(t, state(t));
    if (reason) showToast(reason);
    else setDeleting(t);
  };
  const remove = async (t: ThreadSummary) => {
    setDeleting(null);
    const at = list.rows().findIndex((item) => item.id === t.id);
    const wasOpen = threadId() === t.id;
    await attempt("Couldn't delete the conversation", async () => {
      // Leaving first keeps its unsent message from being saved to a deleted conversation.
      if (wasOpen) await newThread();
      try {
        await call("thread_delete", { threadId: t.id });
      } catch (e) {
        if (wasOpen) await openThread(t.id);
        throw e;
      }
      await refreshAll();
      const next = list.rows()[at] ?? list.rows()[at - 1];
      requestAnimationFrame(() => {
        if (next) focusRow(next.id);
        else list.empty()?.focus();
      });
    });
  };

  const marks = (t: ThreadSummary): MenuItem[] => {
    const item = (label: string, mark: ThreadMark, icon?: "star" | "check" | "folder") => ({
      ...{ label, icon, onSelect: () => void markThread(t, mark) },
    });
    if (t.archived || t.settled) {
      return [
        item("Restore", "restore"),
        ...(t.archived ? [] : [item("Archive", "archive", "folder")]),
        "separator",
      ];
    }
    return [
      t.pinned ? item("Remove from favorites", "unpin", "star") : item("Favorite", "pin", "star"),
      ...(t.unread
        ? [item("Mark as read", "seen")]
        : isWorking(state(t)) || !t.state
          ? []
          : [item("Mark as unread", "unread")]),
      item("Settle", "settle", "check"),
      item("Archive", "archive", "folder"),
      "separator",
    ];
  };

  const menu = (at: MouseEvent | HTMLElement, t: ThreadSummary) => {
    const items: MenuItem[] = [
      ...between(at, t, list.actions?.() ?? { openWorkspace }),
      ...(t.temporary ? [] : marks(t)),
      { label: "Rename", icon: "edit", hint: "F2", onSelect: () => setRenaming(t.id) },
      ...(isBrowsing(workspace()) && t.temporary
        ? [
            {
              label: "Move to a project…",
              icon: "folder" as const,
              onSelect: () => askMove(t.id),
            },
          ]
        : []),
      {
        label: "Delete",
        icon: "trash",
        danger: true,
        hint: "Delete",
        onSelect: () => askDelete(t),
      },
    ];
    openMenu(at, t.title, items);
  };

  /** Whether the key meant something here. */
  const key = (e: KeyboardEvent, t: ThreadSummary): boolean => {
    if (e.altKey || e.ctrlKey) return false;
    if (e.key === "F2") setRenaming(t.id);
    else if (e.key === "Delete") askDelete(t);
    else return false;
    e.preventDefault();
    return true;
  };

  const renamed = (t: ThreadSummary, title: string | null) => {
    setRenaming(null);
    if (title) void renameThread(t.id, title);
    requestAnimationFrame(() => focusRow(t.id));
  };

  const Confirm = () => (
    <Dialog
      open={deleting() !== null}
      title="Delete this conversation?"
      onClose={() => setDeleting(null)}
      footer={
        <>
          <Button kind="quiet" autofocus onClick={() => setDeleting(null)}>
            Keep it
          </Button>
          <Button kind="danger" onClick={() => void remove(deleting() as ThreadSummary)}>
            Delete conversation
          </Button>
        </>
      }
    >
      <p>
        “{deleting()?.title}” and its messages will be removed. Anything you saved from it to a
        notebook stays.
      </p>
    </Dialog>
  );

  return { state, menu, key, renaming, renamed, focusRow, Confirm };
}

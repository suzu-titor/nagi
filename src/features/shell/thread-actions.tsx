import { createSignal } from "solid-js";
import { openWorkspace, session, workspaces } from "../../lib/app-state";
import type { ThreadMark } from "../../lib/commands/threads";
import type { Origin, ThreadSummary } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { Button, Dialog, type IconName, type MenuItem, openMenu, showToast } from "../../ui";
import { conversation, keepUnread, newThread, openThread, threadId } from "../conversation";
import { askResearch, continueIn, copyTo, fileUnder, makeTask } from "./between";
import { attempt } from "./data";
import { LAYOUTS } from "./layouts";
import { askMove } from "./move";
import { assignThreadGroup, createGroup, pushUndo, rail, refreshAll } from "./rail";
import { buildSnoozeMenuItems, CustomSnoozeDialog } from "./SnoozeMenu";
import { ThreadGroupDialog } from "./ThreadGroupDialog";
import {
  canSnooze,
  formatSnoozeWake,
  holdReason,
  isSnoozed,
  isWorking,
  type ThreadState,
  threadState,
} from "./threads";
import type { ShellActions } from "./types";

/** Saves a new name, then reloads so every surface shows it. */
export async function renameThread(id: string, title: string): Promise<void> {
  await attempt("Couldn't rename the conversation", async () => {
    await call("thread_rename", { threadId: id, title });
    await refreshAll();
    if (threadId() === id) await openThread(id);
  });
}

const PROBLEM: Record<ThreadMark, string> = {
  pin: "Couldn't pin the conversation",
  unpin: "Couldn't unpin the conversation",
  settle: "Couldn't settle the conversation",
  archive: "Couldn't archive the conversation",
  restore: "Couldn't restore the conversation",
  seen: "Couldn't mark it as read",
  unread: "Couldn't mark it as unread",
};

/** Marks a conversation. Undoable actions push to the 5-second Ctrl+Z stack. */
export async function markThread(
  t: ThreadSummary,
  mark: ThreadMark,
  silent = false,
): Promise<boolean> {
  const reason = holdReason(t, threadState(t, conversation.open));
  if ((mark === "settle" || mark === "archive") && reason) {
    if (!silent) showToast(reason);
    return false;
  }
  const ok = await attempt(PROBLEM[mark], async () => {
    if (mark === "unread" && threadId() === t.id) keepUnread(t.id);
    await call("thread_mark", { threadId: t.id, mark });
    if (!silent) {
      if (mark === "settle") {
        pushUndo(`Settled “${t.title}”`, () => void markThread(t, "restore", true));
      } else if (mark === "archive") {
        pushUndo(`Archived “${t.title}”`, () => void markThread(t, "restore", true));
      } else if (mark === "pin") {
        pushUndo(`Pinned “${t.title}”`, () => void markThread(t, "unpin", true));
      } else if (mark === "unpin") {
        pushUndo(`Unpinned “${t.title}”`, () => void markThread(t, "pin", true));
      }
    }
    await refreshAll();
    return true;
  });
  return ok === true;
}

/** Snoozes a conversation until `until` (ms, or -1 indefinitely) with 5s undo. */
export async function snoozeThread(
  t: ThreadSummary,
  until: number,
  silent = false,
): Promise<boolean> {
  const reason = holdReason(t, threadState(t, conversation.open));
  if (reason) {
    if (!silent) showToast(reason);
    return false;
  }
  const previous = t.snoozedUntil ?? null;
  const wasPinned = t.pinned;
  const ok = await attempt("Couldn't snooze the conversation", async () => {
    await call("thread_snooze", { threadId: t.id, until });
    if (!silent) {
      const label = formatSnoozeWake(until, Date.now());
      pushUndo(`Snoozed “${t.title}” (${label})`, async () => {
        await call("thread_snooze", { threadId: t.id, until: previous });
        if (wasPinned) await call("thread_mark", { threadId: t.id, mark: "pin" });
        await refreshAll();
      });
    }
    await refreshAll();
    return true;
  });
  return ok === true;
}

/** Wakes a snoozed conversation immediately, with 5s undo. */
export async function wakeThread(t: ThreadSummary, silent = false): Promise<boolean> {
  const previous = t.snoozedUntil ?? null;
  const ok = await attempt("Couldn't wake the conversation", async () => {
    await call("thread_snooze", { threadId: t.id, until: null });
    if (!silent && previous !== null) {
      pushUndo(`Woke “${t.title}”`, async () => {
        await call("thread_snooze", { threadId: t.id, until: previous });
        await refreshAll();
      });
    }
    await refreshAll();
    return true;
  });
  return ok === true;
}

/** Turns automatic settling on or off for one conversation. */
export async function toggleAutoSettle(t: ThreadSummary): Promise<void> {
  const next = t.autoSettle === false;
  await attempt("Couldn't update automatic settling", async () => {
    await call("thread_set_auto_settle", { threadId: t.id, enabled: next });
    await refreshAll();
    showToast(
      next
        ? `Automatic settling turned on for “${t.title}”`
        : `Automatic settling turned off for “${t.title}”`,
    );
  });
}

/** Asks the core to regenerate a title, surviving cleanly if unsupported. */
export async function retitleThread(t: ThreadSummary): Promise<void> {
  try {
    await call("thread_retitle", { threadId: t.id });
    await refreshAll();
    if (threadId() === t.id) await openThread(t.id);
    showToast("Title updated");
  } catch {
    showToast("Title regeneration is not available yet.");
  }
}

/** Applies a mark to multiple conversations at once with one grouped Ctrl+Z undo. */
export async function bulkMark(targets: ThreadSummary[], mark: ThreadMark): Promise<void> {
  const eligible = targets.filter((t) => {
    if (t.temporary) return false;
    if (mark === "settle" || mark === "archive") {
      return holdReason(t, threadState(t, conversation.open)) === null;
    }
    return true;
  });
  if (eligible.length === 0) {
    showToast("None of the selected conversations can be changed right now.");
    return;
  }
  await attempt(PROBLEM[mark], async () => {
    await Promise.all(eligible.map((t) => call("thread_mark", { threadId: t.id, mark })));
    const count = eligible.length;
    const noun = count === 1 ? "1 conversation" : `${count} conversations`;
    const reverse: Partial<Record<ThreadMark, ThreadMark>> = {
      settle: "restore",
      archive: "restore",
      pin: "unpin",
      unpin: "pin",
    };
    const verb: Partial<Record<ThreadMark, string>> = {
      settle: "Settled",
      archive: "Archived",
      pin: "Pinned",
      unpin: "Unpinned",
      restore: "Restored",
    };
    const rev = reverse[mark];
    if (rev && verb[mark]) {
      pushUndo(`${verb[mark]} ${noun}`, async () => {
        await Promise.all(eligible.map((t) => call("thread_mark", { threadId: t.id, mark: rev })));
        await refreshAll();
      });
    }
    await refreshAll();
  });
}

/** Snoozes multiple conversations at once with one grouped undo. */
export async function bulkSnooze(targets: ThreadSummary[], until: number): Promise<void> {
  const eligible = targets.filter((t) => canSnooze(t, threadState(t, conversation.open)));
  if (eligible.length === 0) {
    showToast("None of the selected conversations can be snoozed right now.");
    return;
  }
  const prev = eligible.map((t) => ({ id: t.id, until: t.snoozedUntil ?? null }));
  await attempt("Couldn't snooze those conversations", async () => {
    await Promise.all(eligible.map((t) => call("thread_snooze", { threadId: t.id, until })));
    const count = eligible.length;
    const noun = count === 1 ? "1 conversation" : `${count} conversations`;
    pushUndo(`Snoozed ${noun}`, async () => {
      await Promise.all(prev.map((p) => call("thread_snooze", { threadId: p.id, until: p.until })));
      await refreshAll();
    });
    await refreshAll();
  });
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${label}`);
  } catch {
    showToast(`Couldn't copy ${label}`, { error: true });
  }
}

/** Continuing, copying and filing between Browse, Research and Build. */
function between(
  at: MouseEvent | HTMLElement,
  t: ThreadSummary,
  actions: Pick<ShellActions, "openWorkspace">,
): MenuItem[] {
  const modes = (not: Origin | null, onSelect: (mode: Origin) => void): MenuItem[] =>
    LAYOUTS.filter((l) => l.value !== not).map(({ value, label, icon }) => ({
      label,
      icon,
      onSelect: () => onSelect(value),
    }));
  const next = (label: string, icon: IconName, items: MenuItem[]): MenuItem => ({
    label: `${label}…`,
    icon,
    onSelect: () => openMenu(at, label, [{ heading: label }, ...items]),
  });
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
  ];
}

/** Renaming, marking, snoozing, filing and deleting, for the rows of a list. */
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
  const [deleting, setDeleting] = createSignal<ThreadSummary[] | null>(null);
  const [snoozingCustom, setSnoozingCustom] = createSignal<ThreadSummary[] | null>(null);
  const [groupingFor, setGroupingFor] = createSignal<ThreadSummary[] | null>(null);

  const focusRow = (id: string | undefined) => {
    if (id)
      list
        .root()
        .querySelector<HTMLElement>(`[data-thread="${CSS.escape(id)}"]`)
        ?.focus();
  };
  const state = (t: ThreadSummary): ThreadState => threadState(t, conversation.open);

  const askDelete = (t: ThreadSummary | ThreadSummary[]) => {
    const targets = Array.isArray(t) ? t : [t];
    const blocked = targets.find((item) => holdReason(item, state(item)) !== null);
    if (blocked && targets.length === 1) {
      showToast(holdReason(blocked, state(blocked)) ?? "Stop the reply first.");
      return;
    }
    const deletable = targets.filter((item) => holdReason(item, state(item)) === null);
    if (deletable.length === 0) {
      showToast("None of the selected conversations can be deleted right now.");
      return;
    }
    setDeleting(deletable);
  };

  const remove = async (targets: ThreadSummary[]) => {
    setDeleting(null);
    const first = targets[0];
    if (!first) return;
    const at = list.rows().findIndex((item) => item.id === first.id);
    const openId = threadId();
    const wasOpen = openId !== null && targets.some((t) => t.id === openId);
    await attempt("Couldn't delete the conversation", async () => {
      if (wasOpen) await newThread();
      try {
        for (const t of targets) {
          await call("thread_delete", { threadId: t.id });
        }
      } catch (e) {
        if (wasOpen && openId) await openThread(openId);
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

  const openCustomSnooze = (targets: ThreadSummary[]) => setSnoozingCustom(targets);

  const statusGroup = (t: ThreadSummary): MenuItem[] => {
    const item = (label: string, mark: ThreadMark, icon?: IconName): MenuItem => ({
      label,
      icon,
      onSelect: () => void markThread(t, mark),
    });
    const nowMs = Date.now();
    const snoozed = isSnoozed(t, nowMs);
    if (t.archived || t.settled) {
      return [
        item("Restore", "restore", "reload"),
        ...(t.archived ? [] : [item("Archive", "archive", "archive")]),
      ];
    }
    return [
      t.pinned ? item("Unpin", "unpin", "pinOff") : item("Pin", "pin", "pin"),
      snoozed
        ? {
            label: "Wake",
            icon: "alarmOff",
            onSelect: () => void wakeThread(t),
          }
        : {
            label: "Snooze",
            icon: "clock",
            disabled: !canSnooze(t, state(t)),
            items: buildSnoozeMenuItems(
              (until) => void snoozeThread(t, until),
              () => openCustomSnooze([t]),
            ),
          },
      item("Settle", "settle", "check"),
      ...(t.unread
        ? [item("Mark as read", "seen")]
        : isWorking(state(t)) || !t.state
          ? []
          : [item("Mark as unread", "unread")]),
    ];
  };

  const copyGroup = (t: ThreadSummary): MenuItem[] => {
    const projectPath =
      t.worktreePath ?? workspaces().find((w) => w.id === t.workspaceId)?.path ?? null;
    const children: MenuItem[] = [
      {
        label: "Thread ID",
        icon: "copy",
        onSelect: () => void copyText(t.id, "thread ID"),
      },
      ...(t.branch
        ? [
            {
              label: "Branch",
              icon: "branch" as const,
              onSelect: () => void copyText(t.branch as string, "branch name"),
            },
          ]
        : []),
      ...(projectPath
        ? [
            {
              label: "Path",
              icon: "folder" as const,
              onSelect: () => void copyText(projectPath, "path"),
            },
          ]
        : []),
    ];
    return [{ label: "Copy", icon: "copy", items: children }];
  };

  const groupSubmenu = (targets: ThreadSummary[]): MenuItem => {
    const currentId = targets.length === 1 ? (targets[0]?.groupId ?? null) : null;
    const anyGrouped = targets.some((t) => Boolean(t.groupId));
    const items: MenuItem[] = [
      ...rail.groups.map((g) => ({
        label: g.name,
        icon: "layers" as const,
        checked: currentId === g.id,
        onSelect: () =>
          void assignThreadGroup(
            targets.map((t) => t.id),
            g.id,
          ),
      })),
      ...(rail.groups.length > 0 ? ["separator" as const] : []),
      {
        label: "New group…",
        icon: "folderPlus" as const,
        onSelect: () => setGroupingFor(targets),
      },
      ...(anyGrouped
        ? [
            {
              label: "Remove from group",
              icon: "close" as const,
              onSelect: () =>
                void assignThreadGroup(
                  targets.map((t) => t.id),
                  null,
                ),
            },
          ]
        : []),
    ];
    return { label: "Group", icon: "layers", items };
  };

  const menu = (at: MouseEvent | HTMLElement, t: ThreadSummary, extraTop?: MenuItem[]) => {
    const editGroup: MenuItem[] = [
      { label: "Rename", icon: "edit", hint: "F2", onSelect: () => setRenaming(t.id) },
      ...(t.state
        ? [
            {
              label: "Regenerate title",
              icon: "sparkles" as const,
              onSelect: () => void retitleThread(t),
            },
          ]
        : []),
      ...(!t.temporary
        ? [
            {
              label: "Auto-settle when quiet",
              checked: t.autoSettle !== false,
              onSelect: () => void toggleAutoSettle(t),
            },
            groupSubmenu([t]),
          ]
        : []),
      ...between(
        at,
        t,
        list.actions?.() ?? { openWorkspace: (to, at) => openWorkspace(to, { at }) },
      ),
      ...(!t.parentThreadId
        ? [
            {
              label: t.temporary ? "Move to a project…" : "Move to another project…",
              icon: "folder" as const,
              onSelect: () => askMove(t.id),
            },
          ]
        : []),
    ];
    const removeGroup: MenuItem[] = [
      ...(!t.temporary && !t.archived
        ? [
            {
              label: "Archive",
              icon: "archive" as const,
              onSelect: () => void markThread(t, "archive"),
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
    const items: MenuItem[] = [
      ...(extraTop && extraTop.length > 0 ? [...extraTop, "separator" as const] : []),
      ...(t.temporary ? [] : [...statusGroup(t), "separator" as const]),
      ...editGroup,
      "separator",
      ...copyGroup(t),
      "separator",
      ...removeGroup,
    ];
    openMenu(at, t.title, items);
  };

  /** Bulk context menu when several conversations are selected at once. */
  const bulkMenu = (
    at: MouseEvent | HTMLElement,
    targets: ThreadSummary[],
    onDone?: () => void,
  ) => {
    const allPinned = targets.every((t) => t.pinned);
    const items: MenuItem[] = [
      { heading: `${targets.length} selected` },
      {
        label: allPinned ? "Unpin all" : "Pin all",
        icon: allPinned ? "pinOff" : "pin",
        onSelect: () => {
          void bulkMark(targets, allPinned ? "unpin" : "pin");
          onDone?.();
        },
      },
      {
        label: "Snooze",
        icon: "clock",
        items: buildSnoozeMenuItems(
          (until) => {
            void bulkSnooze(targets, until);
            onDone?.();
          },
          () => openCustomSnooze(targets),
        ),
      },
      {
        label: "Settle all",
        icon: "check",
        onSelect: () => {
          void bulkMark(targets, "settle");
          onDone?.();
        },
      },
      groupSubmenu(targets),
      "separator",
      {
        label: "Archive all",
        icon: "archive",
        onSelect: () => {
          void bulkMark(targets, "archive");
          onDone?.();
        },
      },
      {
        label: "Delete all",
        icon: "trash",
        danger: true,
        onSelect: () => {
          askDelete(targets);
          onDone?.();
        },
      },
    ];
    openMenu(at, `${targets.length} conversations`, items);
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

  const Confirm = () => {
    const targets = () => deleting() ?? [];
    const customTargets = () => snoozingCustom() ?? [];
    return (
      <>
        <Dialog
          open={targets().length > 0}
          title={
            targets().length === 1
              ? "Delete this conversation?"
              : `Delete ${targets().length} conversations?`
          }
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button kind="quiet" autofocus onClick={() => setDeleting(null)}>
                Keep it
              </Button>
              <Button kind="danger" onClick={() => void remove(targets())}>
                {targets().length === 1 ? "Delete conversation" : `Delete ${targets().length}`}
              </Button>
            </>
          }
        >
          <p>
            {targets().length === 1
              ? `“${targets()[0]?.title}” and its messages will be removed. Anything you saved from it to a notebook stays.`
              : `These ${targets().length} conversations and their messages will be removed. Anything you saved from them to a notebook stays.`}
          </p>
        </Dialog>
        <CustomSnoozeDialog
          open={customTargets().length > 0}
          title={customTargets().length === 1 ? customTargets()[0]?.title : undefined}
          onClose={() => setSnoozingCustom(null)}
          onSnooze={(until) => {
            const list = customTargets();
            if (list.length === 1 && list[0]) void snoozeThread(list[0], until);
            else if (list.length > 1) void bulkSnooze(list, until);
          }}
        />
        <ThreadGroupDialog
          open={groupingFor() !== null}
          onClose={() => setGroupingFor(null)}
          onSave={async (name, icon) => {
            const targets = groupingFor() ?? [];
            const created = await createGroup(name, icon);
            if (created && targets.length > 0) {
              await assignThreadGroup(
                targets.map((t) => t.id),
                created.id,
              );
            }
          }}
        />
      </>
    );
  };

  return {
    state,
    menu,
    bulkMenu,
    key,
    renaming,
    renamed,
    focusRow,
    openCustomSnooze,
    askDelete,
    Confirm,
  };
}

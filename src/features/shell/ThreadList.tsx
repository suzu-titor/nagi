import { createEffect, createSignal, For, on, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ThreadSummary } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import {
  Button,
  Dialog,
  IconButton,
  type MenuItem,
  openMenu,
  showToast,
  useGlide,
  useListMotion,
} from "../../ui";
import { conversation, newThread, openThread, refreshList, threadId } from "../conversation";
import { attempt } from "./data";
import { askMove } from "./move";
import { keepReason, threadWord } from "./threads";
import { showTalk } from "./view";
import { isBrowsing } from "./workspaces";

/** An inline name. Enter or leaving keeps it, Escape puts the old one back. */
export function RenameField(props: { title: string; onDone: (title: string | null) => void }) {
  let input!: HTMLInputElement;
  let done = false;
  const finish = (title: string | null) => {
    if (done) return;
    done = true;
    const next = title?.trim();
    props.onDone(next && next !== props.title ? next : null);
  };
  return (
    <input
      ref={(el) => {
        input = el;
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
      }}
      class="bw-rename"
      aria-label="Conversation name"
      value={props.title}
      onBlur={() => finish(input.value)}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        finish(e.key === "Enter" ? input.value : null);
      }}
    />
  );
}

/** Saves a new name, then reloads so every surface shows it. */
export async function renameThread(id: string, title: string): Promise<void> {
  await attempt("Couldn't rename the conversation", async () => {
    await call("thread_rename", { threadId: id, title });
    await refreshList();
    if (threadId() === id) await openThread(id);
  });
}

export function ThreadList(props: {
  label: string;
  /** Set when choosing a conversation takes the list off the screen. */
  onOpen?: () => void;
}) {
  let list!: HTMLUListElement;
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal<ThreadSummary | null>(null);

  useGlide(() => list, threadId, ".sb-row[data-current]");
  useListMotion(() => list);
  // What a conversation left behind, such as an answered question, is only in the list.
  createEffect(on(threadId, () => void refreshList().catch(() => {})));

  const word = (t: ThreadSummary) => threadWord(t, conversation.open);
  const listed = () => conversation.list.some((t) => t.id === threadId());
  const row = (id: string) =>
    list.querySelector<HTMLElement>(`[data-thread="${CSS.escape(id)}"]`) ?? undefined;
  const focusRow = (id: string | undefined) => id && row(id)?.focus();

  const open = (id: string) => {
    showTalk();
    props.onOpen?.();
    void attempt("Couldn't open that conversation", () => openThread(id));
  };
  const askDelete = (t: ThreadSummary) => {
    const reason = keepReason(word(t));
    if (reason) showToast(reason);
    else setDeleting(t);
  };
  const remove = async (t: ThreadSummary) => {
    setDeleting(null);
    const at = conversation.list.findIndex((item) => item.id === t.id);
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
      await refreshList();
      const next = conversation.list[at] ?? conversation.list[at - 1];
      requestAnimationFrame(() => {
        if (next) focusRow(next.id);
        else list.closest("nav")?.querySelector<HTMLElement>(".bw-new")?.focus();
      });
    });
  };

  const menu = (at: MouseEvent | HTMLElement, t: ThreadSummary) => {
    const items: MenuItem[] = [
      { label: "Rename", icon: "edit", hint: "F2", onSelect: () => setRenaming(t.id) },
      ...(isBrowsing(workspace())
        ? [
            {
              label: "Move to a project…",
              icon: "folder" as const,
              onSelect: () => askMove(t.id),
            },
          ]
        : []),
      { label: "Delete", icon: "trash", hint: "Delete", onSelect: () => askDelete(t) },
    ];
    openMenu(at, t.title, items);
  };

  const key = (e: KeyboardEvent, t: ThreadSummary) => {
    if (e.altKey || e.ctrlKey) return;
    const all = conversation.list;
    const at = all.findIndex((x) => x.id === t.id);
    const moves: Record<string, ThreadSummary | undefined> = {
      ArrowDown: all[at + 1],
      ArrowUp: all[at - 1],
      Home: all[0],
      End: all.at(-1),
    };
    if (Object.hasOwn(moves, e.key)) focusRow(moves[e.key]?.id);
    else if (e.key === "F2") setRenaming(t.id);
    else if (e.key === "Delete") askDelete(t);
    else return;
    e.preventDefault();
  };

  const done = (t: ThreadSummary, title: string | null) => {
    setRenaming(null);
    if (title) void renameThread(t.id, title);
    requestAnimationFrame(() => focusRow(t.id));
  };

  return (
    <>
      <ul ref={list} class="bw-threads" aria-label={props.label}>
        <For each={conversation.list} fallback={<li class="sb-empty">No conversations yet.</li>}>
          {(t, i) => {
            const current = () => t.id === threadId();
            return (
              <li
                class="sb-row"
                data-current={current() ? "" : undefined}
                data-two={word(t) ? "" : undefined}
              >
                <Show
                  when={renaming() !== t.id}
                  fallback={<RenameField title={t.title} onDone={(title) => done(t, title)} />}
                >
                  <button
                    type="button"
                    class="sb-row-main"
                    data-thread={t.id}
                    aria-current={current() ? "page" : undefined}
                    aria-keyshortcuts="F2 Delete"
                    // One row in the list takes Tab; arrow keys reach the others.
                    tabIndex={current() || (i() === 0 && !listed()) ? 0 : -1}
                    title={t.title}
                    onClick={() => open(t.id)}
                    onContextMenu={(e) => menu(e, t)}
                    onKeyDown={(e) => key(e, t)}
                  >
                    <span class="bw-row-title">{t.title}</span>
                    <Show when={word(t)}>
                      {(state) => (
                        <span
                          class="bw-row-state"
                          data-asks={state() === "Waiting for you" ? "" : undefined}
                        >
                          {state()}
                        </span>
                      )}
                    </Show>
                  </button>
                  <IconButton
                    icon="more"
                    size={14}
                    label={`Change ${t.title}`}
                    aria-haspopup="menu"
                    tabIndex={-1}
                    onClick={(e) => menu(e.currentTarget, t)}
                  />
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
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
    </>
  );
}

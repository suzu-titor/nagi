import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { workspace } from "../../lib/app-state";
import type { ThreadSummary } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import { nameOf, namingAt, pathItem, type Typing, talkItem } from "./mentions";
import { inWords } from "./message";
import { type OfferedRow, OfferedRows, useOffered } from "./Offered";
import {
  addContext,
  conversation,
  currentPlace,
  draft,
  patchDraft,
  setNotice,
  threadId,
} from "./state";

const MOST_FILES = 40;
const MOST_TALKS = 6;
const WAIT = 80;

type Row = OfferedRow & ({ path: string } | { talk: ThreadSummary });

/** What "@" offers, as a drawer on the box: files, folders and other conversations. */
export function MentionMenu(props: { box: () => HTMLTextAreaElement }) {
  const [typing, setTyping] = createSignal<Typing | null>(null);
  const [closed, setClosed] = createSignal<number | null>(null);
  const [found, setFound] = createSignal<string[]>([]);
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  const find = (query: string) => {
    const mine = ++asked;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const here = workspace();
      const files = here?.path
        ? await call("files_find", {
            ...{ workspaceId: here.id, threadId: threadId(), query },
          }).catch(() => [])
        : [];
      if (mine !== asked) return;
      setFound((files ?? []).slice(0, MOST_FILES));
      list.first();
    }, WAIT);
  };

  const rows = createMemo((): Row[] | null => {
    const now = typing();
    if (!now || closed() === now.start) return null;
    const query = now.query.toLowerCase();
    const talks = conversation.list
      .filter((t) => t.id !== threadId() && t.title.toLowerCase().includes(query))
      .slice(0, MOST_TALKS)
      .map((talk) => ({
        ...{ key: `talk:${talk.id}`, label: talk.title, note: "Conversation" },
        ...{ icon: "agent" as const, talk },
      }));
    const files = found().map((path) => {
      const item = pathItem(path);
      return {
        key: path,
        label: item.title,
        note: item.path.slice(0, -item.title.length).replace(/[/\\]$/, ""),
        icon: item.folder ? ("folder" as const) : ("file" as const),
        path,
      };
    });
    const all = [...files, ...talks];
    return all.length ? all : null;
  });

  const look = () => {
    const box = props.box();
    const at = box.selectionStart;
    const next = at === box.selectionEnd ? namingAt(box.value, at) : null;
    const before = typing();
    if (next?.start !== closed()) setClosed(null);
    setTyping(next);
    if (!next) {
      asked += 1;
      clearTimeout(timer);
      setFound([]);
    } else if (next.query !== before?.query || next.start !== before.start) find(next.query);
  };

  const take = async (index: number) => {
    const row = rows()?.[index];
    const now = typing();
    if (!row || !now) return;
    const box = props.box();
    const end = box.selectionStart;
    const name = "path" in row ? nameOf(pathItem(row.path)) : `@${row.label.trim()}`;
    const rest = box.value.slice(end).replace(/^ /, "");
    const text = `${box.value.slice(0, now.start)}${name} ${rest}`;
    const caret = now.start + (name?.length ?? 0) + 1;
    setTyping(null);
    // The words first: what goes along follows them.
    patchDraft({ text });
    box.value = text;
    box.setSelectionRange(caret, caret);
    if ("path" in row) return void addContext(pathItem(row.path));
    // Unlike its id, this stays the same when an unsent message gets its conversation.
    const mine = currentPlace();
    try {
      const { runs } = await call("thread_open", {
        threadId: row.talk.id,
        workspaceId: row.talk.workspaceId,
      });
      const item = talkItem(row.talk, runs);
      // It may have been taken out again, or another conversation opened.
      if (currentPlace() === mine && draft().text.includes(nameOf(item) ?? "")) addContext(item);
    } catch (e) {
      setNotice(inWords(e));
    }
  };

  const list = useOffered({
    ...{ id: "bc-names", box: () => props.box(), look },
    rows,
    take: (index) => void take(index),
    close: () => setClosed(typing()?.start ?? null),
    leave: () => setTyping(null),
  });

  return (
    <Show when={rows()}>
      {(now) => (
        <div class="bc-menu" id="bc-names" role="listbox" aria-label="Files and conversations">
          <OfferedRows
            id="bc-names"
            rows={now()}
            now={list.now()}
            onTake={(index) => void take(index)}
          />
        </div>
      )}
    </Show>
  );
}

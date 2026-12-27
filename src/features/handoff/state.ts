/** What was handed on, from every project, and how far each is. */
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import type { Handoff, HandoffDetail } from "../../lib/commands/handoffs";
import { call } from "../../lib/ipc";
import { isMain, say } from "../../lib/windows";

export const [handoffs, setHandoffs] = createStore<Handoff[]>([]);
export const handoffOf = (id: string) => handoffs.find((h) => h.id === id);
/** Asked for in this conversation, oldest first. */
export const from = (threadId: string | undefined) =>
  threadId ? handoffs.filter((h) => h.fromThreadId === threadId) : [];
/** The last one that worked on a research. */
export const lastFor = (researchId: string) =>
  handoffs.findLast((h) => h.kind === "research" && h.researchId === researchId);

export async function loadHandoffs(): Promise<void> {
  const list = await call("handoff_list");
  // Those that began while the list was on its way are newer than it.
  const newer = handoffs.filter((h) => !list.some((l) => l.id === h.id)).map((h) => unwrap(h));
  const cut = list.filter((h) => h.state === "working" && !handoffOf(h.id));
  setHandoffs(reconcile([...list, ...structuredClone(newer)], { key: "id" }));
  // The main window works on them all, and tells the others how far each is.
  if (!isMain()) return;
  // The window was loaded again. A build went on without it, and a research could not.
  for (const { id, kind } of cut) {
    if (kind === "build") void import("./build").then((b) => b.follow(id));
    else {
      update(id, (_, item) => {
        item.state = "stopped";
      });
    }
  }
}

let saving: Promise<unknown> = Promise.resolve();
/** One after another, so that the last one is what stays. */
export function save(id: string): Promise<void> {
  const item = handoffOf(id);
  if (!item) return Promise.resolve();
  const now = structuredClone(unwrap(item));
  say({ kind: "handoff", item: now });
  const work = saving.catch(() => {}).then(() => call("handoff_save", { item: now }));
  saving = work;
  return work.then(() => {});
}

/** The main window has told how far one is. */
export function toldOf(item: Handoff): void {
  const at = handoffs.findIndex((h) => h.id === item.id);
  setHandoffs(at < 0 ? handoffs.length : at, reconcile(item));
}

export async function addHandoff(item: Handoff): Promise<void> {
  setHandoffs(handoffs.length, structuredClone(item));
  try {
    await save(item.id);
  } catch (cause) {
    setHandoffs((all) => all.filter((h) => h.id !== item.id));
    throw cause;
  }
}

/** Shows a change at once and saves it. The work itself never waits for that. */
export function update(id: string, change: (detail: HandoffDetail, item: Handoff) => void): void {
  setHandoffs(
    (h) => h.id === id,
    produce((item) => {
      change(item.detail, item);
      if (item.state === "working") item.detail.endedAt = null;
      else item.detail.endedAt ??= Date.now();
    }),
  );
  void save(id).catch(() => {});
}

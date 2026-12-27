/**
 * Where a build works: the project's own folder, a new worktree, or Nagi's copy. It is chosen
 * before the first message and settled with it.
 */
import { createSignal } from "solid-js";
import { settings, workspace } from "../../lib/app-state";
import type { Branch, WorkPlace } from "../../lib/commands/build";
import type { ContextAttachment } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { AI } from "../../lib/prefs/ai";
import type { IconName } from "../../ui";
import { projectDefaults } from "./project-defaults";
import { conversation, draft, ensureThread, patchDraft, runs } from "./state";
import { isSource, isTalk } from "./turn";

type Kind = WorkPlace["kind"];

export const PLACES: readonly { value: Kind; icon: IconName; label: string; says: string }[] = [
  {
    value: "project",
    icon: "folder",
    label: "Project folder",
    says: "Changes show up in your files at once.",
  },
  {
    value: "worktree",
    icon: "worktree",
    label: "New worktree",
    says: "A folder of its own, on a branch of its own.",
  },
  {
    value: "copy",
    icon: "copy",
    label: "Nagi's copy",
    says: "You add the changes to the project yourself.",
  },
];
export const placeWords = (kind: Kind) => PLACES.find((p) => p.value === kind) ?? PLACES[0];

/** It holds words from the web or from a research, which nobody has checked as an order. */
const fromOutside = (item: ContextAttachment) =>
  isSource(item) ||
  (item.kind === "note" && !isTalk(item)) ||
  (item.kind === "element" && !/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(item.url));

/** A build has begun here, so its place is what it is. */
export const placeSettled = () => runs().some((r) => r.mode === "build");

const asPlace = (kind: Kind): WorkPlace =>
  kind === "worktree" ? { kind, branch: null, base: null, path: null } : { kind };

/** What nobody chose: Nagi's copy for what came from outside, or else what the settings say. */
const usualPlace = (): WorkPlace =>
  asPlace(
    draft().attachments.some(fromOutside)
      ? "copy"
      : (projectDefaults()?.defaultPlace ?? settings()?.ai?.place ?? AI.place),
  );

/** Where the next build works. */
export function placeNow(): WorkPlace {
  const settled =
    runs().findLast((r) => r.build)?.build?.place ??
    // From before there was a choice.
    (placeSettled() ? asPlace("copy") : null);
  return settled ?? draft().place ?? conversation.open?.thread.place ?? usualPlace();
}

export const choosePlace = (kind: Kind) => patchDraft({ place: asPlace(kind) });
/** What a new worktree's branch starts from. */
export const chooseBase = (base: string) =>
  patchDraft({ place: { kind: "worktree", branch: null, base, path: null } });

const same = (a: WorkPlace | null | undefined, b: WorkPlace) =>
  JSON.stringify(a ?? null) === JSON.stringify(b);

/**
 * Tells the core before the first build. It follows the settings by itself, so only another
 * choice is told. When that fails nothing may start: it would work in the wrong place.
 */
export async function settlePlace(): Promise<void> {
  if (draft().mode !== "build" || placeSettled()) return;
  const place = JSON.parse(JSON.stringify(placeNow())) as WorkPlace;
  if (!draft().place && same(place, asPlace(settings()?.ai?.place ?? AI.place))) return;
  const threadId = await ensureThread();
  if (same(conversation.open?.thread.place, place)) return;
  try {
    await call("thread_set_place", { threadId, place });
  } catch (e) {
    // A core that knows no places builds in Nagi's copy, which is what is wanted then.
    const unknown = e instanceof AppError && e.code === "internal";
    if (!(unknown && place.kind === "copy" && /thread_set_place/.test(e.message))) throw e;
  }
}

const [branches, setBranches] = createSignal<Branch[]>([]);

export { branches };
export const branchNow = () => branches().find((b) => b.current)?.name ?? null;

/** Empty where there is no Git, or where it can't say. */
export async function loadBranches(): Promise<void> {
  const here = workspace();
  if (!here?.path) return void setBranches([]);
  const found = await call("git_branches", { workspaceId: here.id, threadId: null }).catch(
    () => [],
  );
  if (workspace()?.id === here.id) setBranches(found ?? []);
}

export async function switchBranch(branch: string, create: boolean): Promise<void> {
  const here = workspace();
  if (!here) return;
  await call("git_switch", { workspaceId: here.id, threadId: null, branch, create });
  await loadBranches();
}

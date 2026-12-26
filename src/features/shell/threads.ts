import type {
  AgentProvider,
  Origin,
  TalkFilter,
  ThreadContent,
  ThreadSummary,
  Workspace,
} from "../../lib/contracts";

/**
 * What a conversation is doing or how it ended, most pressing first. The person's own
 * marks, settled and archived, are kept apart: they say where it is listed.
 */
export type ThreadState =
  | "approval"
  | "question"
  | "working"
  | "queued"
  | "review"
  | "failed"
  | "cut"
  | "stopped"
  | "done"
  | "new";

export const STATE_WORD: Record<ThreadState, string> = {
  approval: "Needs permission",
  question: "Has a question",
  working: "Working",
  queued: "Waiting for a place",
  review: "Changes to review",
  failed: "Failed",
  cut: "Cut off",
  stopped: "Stopped",
  done: "Finished",
  new: "Not sent yet",
};

/** Nothing goes on here before the person does something. */
export const needsYou = (state: ThreadState) =>
  state === "approval" || state === "question" || state === "review";
export const isWorking = (state: ThreadState) =>
  state === "approval" || state === "working" || state === "queued";

/** Every run in the open conversation, helpers' included. */
const allRuns = (open: ThreadContent) => [...open.runs, ...open.helpers.flatMap((h) => h.runs)];

/** Permission requests that wait for an answer. */
export function waitingCount(open: ThreadContent | null): number {
  if (!open) return 0;
  return allRuns(open)
    .filter((r) => r.state === "waiting")
    .reduce((n, r) => n + r.approvals.filter((a) => a.answer === null).length, 0);
}

/**
 * The open conversation is read from what is on screen, helpers included. For the
 * others the summary says whether something there waits or a helper still works.
 */
export function threadState(summary: ThreadSummary, open: ThreadContent | null): ThreadState {
  const here = open?.thread.id === summary.id ? allRuns(open) : null;
  const some = (state: string) =>
    here ? here.some((r) => r.state === state) : summary.state === state;
  if (some("waiting") || (!here && summary.needsAnswer)) return "approval";
  if (some("running") || (!here && summary.helpersActive > 0)) return "working";
  if (some("queued")) return "queued";
  if (summary.asks) return "question";
  if (summary.reviewOpen) return "review";
  switch (summary.state) {
    case "failed":
      return "failed";
    case "interrupted":
      return "cut";
    case "cancelled":
      return "stopped";
    case null:
      return "new";
    default:
      return "done";
  }
}

/** Why a conversation cannot be put away or deleted yet, or null when it can. */
export function keepReason(state: ThreadState): string | null {
  if (isWorking(state)) return "Stop the reply first.";
  return state === "review" ? "Accept or discard the proposed changes first." : null;
}

/** What makes `keepReason` stop it too, whatever else the row says first. */
export const holdReason = (t: ThreadSummary, state: ThreadState) =>
  keepReason(state) ?? (t.reviewOpen ? keepReason("review") : null);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const UNITS = [
  [365 * DAY, "y", "year"],
  [7 * DAY, "w", "week"],
  [DAY, "d", "day"],
  [HOUR, "h", "hour"],
  [MINUTE, "m", "minute"],
] as const;

/** How long ago, as short as a row allows, and in words for who hears it. */
export function ago(at: number, now: number): { short: string; long: string } {
  const past = Math.max(0, now - at);
  const unit = UNITS.find(([size]) => past >= size);
  if (!unit) return { short: "now", long: "just now" };
  const n = Math.floor(past / unit[0]);
  return { short: `${n}${unit[1]}`, long: `${n} ${unit[2]}${n === 1 ? "" : "s"} ago` };
}

export const PROVIDER: Record<AgentProvider["id"], string> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  kimi: "Kimi",
};
/** Conversations from another program can have answers from ones that Nagi cannot ask. */
export const providerWord = (id: string): string =>
  PROVIDER[id as AgentProvider["id"]] ??
  `${id.slice(0, 1).toUpperCase()}${id.slice(1).replaceAll("_", " ")}`;

/** Where conversations are from, and then what state they are in. One choice at a time. */
export const FILTERS: { heading: string; options: { value: TalkFilter; label: string }[] }[] = [
  {
    heading: "From",
    options: [
      { value: "mode", label: "This mode" },
      { value: "all", label: "All" },
      { value: "browse", label: "Browse" },
      { value: "research", label: "Research" },
      { value: "build", label: "Build" },
    ],
  },
  {
    heading: "Only",
    options: [
      { value: "needs", label: "Needs you" },
      { value: "working", label: "Working" },
      { value: "unread", label: "Unread" },
      { value: "favorites", label: "Favorites" },
      { value: "settled", label: "Settled" },
      { value: "archived", label: "Archived" },
    ],
  },
];
export const filterName = (filter: TalkFilter) =>
  FILTERS.flatMap((g) => g.options).find((o) => o.value === filter)?.label ?? "";

export interface RailGroup {
  project: Workspace;
  threads: ThreadSummary[];
}
export interface RailContent {
  groups: RailGroup[];
  /** From before conversations belonged to a place. They stay together until they are filed. */
  earlier: ThreadSummary[];
  settled: ThreadSummary[];
  archived: ThreadSummary[];
}

/** The place whose conversations a filter shows, or null when it does not go by place. */
export const placeOf = (filter: TalkFilter, mode: Origin): Origin | null =>
  filter === "mode"
    ? mode
    : filter === "browse" || filter === "research" || filter === "build"
      ? filter
      : null;

const inState = (t: ThreadSummary, state: ThreadState, filter: TalkFilter) => {
  if (filter === "needs") return needsYou(state);
  if (filter === "working") return isWorking(state);
  if (filter === "unread") return t.unread;
  if (filter === "favorites") return t.pinned;
  if (filter === "settled") return t.settled;
  return filter !== "archived" || t.archived;
};

/**
 * Whether a list of one place has this conversation. Nobody knows where the ones from before
 * belong, so every place has them. In the person's own list nothing that waits for them is
 * left out, wherever it is from.
 */
const isFrom = (t: ThreadSummary, state: ThreadState, filter: TalkFilter, mode: Origin) => {
  const place = placeOf(filter, mode);
  if (!place || t.origin === null || t.origin === place) return true;
  return filter === "mode" && needsYou(state);
};

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const byActivity = (a: ThreadSummary, b: ThreadSummary) =>
  Number(b.pinned) - Number(a.pinned) || b.activeAt - a.activeAt;

/**
 * Sorts every conversation into its place. A search looks everywhere: in every mode, and among
 * the settled and archived ones. Without one, archived conversations only show on request.
 */
export function arrange(
  threads: ThreadSummary[],
  projects: Workspace[],
  options: {
    filter: TalkFilter;
    /** The mode the list is in. */
    mode: Origin;
    search: string;
    state: (t: ThreadSummary) => ThreadState;
    /** Other words a conversation is found by, such as its model's name. */
    words?: (t: ThreadSummary) => string;
    /** Conversations in which the words were written. */
    written?: ReadonlySet<string>;
  },
): RailContent {
  const { filter, mode } = options;
  const wanted = wordsOf(options.search);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const kept = threads
    .filter((t) => {
      const state = options.state(t);
      if (!names.has(t.workspaceId) || !inState(t, state, filter)) return false;
      return wanted.length > 0 || isFrom(t, state, filter, mode);
    })
    .filter((t) => {
      if (wanted.length > 0 && options.written?.has(t.id)) return true;
      const words = [t.title, names.get(t.workspaceId), t.branch, options.words?.(t)];
      const known = wordsOf(words.join(" "));
      // Found by how a word starts, so "la" finds lamps but not every Claude.
      return wanted.every((word) => known.some((k) => k.startsWith(word)));
    })
    .sort(byActivity);
  const everywhere = wanted.length > 0 || filter === "archived";
  const listed = kept.filter((t) => !t.settled && !t.archived);
  const groups = projects.map((project) => ({
    project,
    threads: listed.filter((t) => t.workspaceId === project.id && t.origin !== null),
  }));
  const narrowed = wanted.length > 0 || (filter !== "all" && filter !== "mode");
  return {
    groups: narrowed ? groups.filter((g) => g.threads.length > 0) : groups,
    earlier: listed.filter((t) => t.origin === null),
    settled: kept.filter((t) => t.settled && !t.archived),
    archived: everywhere ? kept.filter((t) => t.archived) : [],
  };
}

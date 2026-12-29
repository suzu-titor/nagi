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
/** Working quietly in the background without waiting on the person. */
export const isBackgroundWorking = (state: ThreadState) =>
  state === "working" || state === "queued";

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
  if (here?.some((r) => r.build?.choices)) return "question";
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

/** Whether a conversation is currently snoozed (indefinitely or until a future time). */
export const isSnoozed = (t: ThreadSummary, now: number): boolean =>
  !t.settled &&
  !t.archived &&
  t.snoozedUntil != null &&
  (t.snoozedUntil === -1 || t.snoozedUntil > now);

/** Whether a snoozed conversation has woken up and has not been seen yet. */
export const isWoke = (t: ThreadSummary, now: number): boolean =>
  !t.settled &&
  !t.archived &&
  !isSnoozed(t, now) &&
  (t.wokeAt != null || (t.snoozedUntil != null && t.snoozedUntil > 0 && t.snoozedUntil <= now));

/** Whether this conversation can be snoozed right now. */
export const canSnooze = (t: ThreadSummary, state: ThreadState): boolean =>
  !t.temporary && !t.archived && holdReason(t, state) === null;

const SECOND = 1_000;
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

/** Compact live duration for running builds, e.g. "12s", "2m 15s", "1h 4m". */
export function formatWorkingDuration(startedAt: number | null | undefined, now: number): string {
  if (startedAt == null || !Number.isFinite(startedAt)) return "";
  const secs = Math.max(0, Math.floor((now - startedAt) / SECOND));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

/** Short label for when a snoozed conversation wakes up. */
export function formatSnoozeWake(until: number, now: number): string {
  if (until === -1) return "Indefinitely";
  const diff = until - now;
  if (diff <= 0) return "Waking";
  if (diff < HOUR) return `In ${Math.max(1, Math.round(diff / MINUTE))}m`;
  if (diff < 6 * HOUR) return `In ${Math.round(diff / HOUR)}h`;
  const target = new Date(until);
  const current = new Date(now);
  const time = target.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay =
    target.getFullYear() === current.getFullYear() &&
    target.getMonth() === current.getMonth() &&
    target.getDate() === current.getDate();
  if (sameDay) return `Today ${time}`;
  const tomorrow = new Date(current);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    target.getFullYear() === tomorrow.getFullYear() &&
    target.getMonth() === tomorrow.getMonth() &&
    target.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Tomorrow ${time}`;
  const day = target.toLocaleDateString([], { weekday: "short" });
  return `${day} ${time}`;
}

export const PROVIDER: Record<AgentProvider["id"], string> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  gemini: "Gemini",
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
      { value: "mode", label: "This place" },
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
      { value: "favorites", label: "Pinned" },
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
  snoozed: ThreadSummary[];
  settled: ThreadSummary[];
  archived: ThreadSummary[];
}

/** Flat T3-style sections for Build's sidebar. */
export interface RailFlat {
  drafts: ThreadSummary[];
  pinned: ThreadSummary[];
  active: ThreadSummary[];
  working: ThreadSummary[];
  snoozed: ThreadSummary[];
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

/** Extracts quoted `"exact phrases"` and unquoted prefix words from a search query. */
export function parseSearchQuery(raw: string): { phrases: string[]; words: string[] } {
  const phrases: string[] = [];
  const rest = raw.replace(/"([^"]+)"/g, (_, phrase: string) => {
    const clean = phrase.trim().toLowerCase();
    if (clean) phrases.push(clean);
    return " ";
  });
  return { phrases, words: wordsOf(rest) };
}

function matchesSearch(
  t: ThreadSummary,
  projectName: string | undefined,
  extraWords: string | undefined,
  query: { phrases: string[]; words: string[] },
  written: ReadonlySet<string> | undefined,
): boolean {
  if (query.phrases.length === 0 && query.words.length === 0) return true;
  const prText = t.pullRequest ? `#${t.pullRequest.number}` : "";
  const haystack = [t.title, projectName, t.branch, t.draftText, prText, extraWords]
    .filter(Boolean)
    .join(" ");
  const lower = haystack.toLowerCase();
  const phraseOk = query.phrases.every((p) => lower.includes(p));
  if (!phraseOk) return Boolean(written?.has(t.id) && query.phrases.length === 0);
  if (query.words.length === 0) return true;
  if (written?.has(t.id)) return true;
  const known = wordsOf(haystack);
  return query.words.every((word) => known.some((k) => k.startsWith(word)));
}

const byOrderOrActivity = (a: ThreadSummary, b: ThreadSummary) => {
  const ao = a.sortOrder ?? null;
  const bo = b.sortOrder ?? null;
  if (ao !== null && bo !== null && ao !== bo) return ao - bo;
  if (ao !== null && bo === null) return -1;
  if (ao === null && bo !== null) return 1;
  return b.activeAt - a.activeAt;
};

const byActivity = (a: ThreadSummary, b: ThreadSummary) =>
  Number(b.pinned) - Number(a.pinned) || byOrderOrActivity(a, b);

const bySnoozeWake = (a: ThreadSummary, b: ThreadSummary) => {
  const au = a.snoozedUntil ?? -1;
  const bu = b.snoozedUntil ?? -1;
  if (au === -1 && bu === -1) return b.activeAt - a.activeAt;
  if (au === -1) return 1;
  if (bu === -1) return -1;
  return au - bu;
};

export interface ArrangeOptions {
  filter: TalkFilter;
  /** The mode the list is in. */
  mode: Origin;
  search: string;
  state: (t: ThreadSummary) => ThreadState;
  /** Other words a conversation is found by, such as its model's name. */
  words?: (t: ThreadSummary) => string;
  /** Conversations in which the words were written. */
  written?: ReadonlySet<string>;
  /** Restrict to these project IDs when non-empty. */
  projectIds?: ReadonlySet<string>;
  /** Reference time for snooze checks. */
  now?: number;
}

/**
 * Sorts every conversation into project groups. Used in grouped view and in
 * Browse/Research's recent conversations list.
 */
export function arrange(
  threads: ThreadSummary[],
  projects: Workspace[],
  options: ArrangeOptions,
): RailContent {
  const { filter, mode, projectIds } = options;
  const now = options.now ?? Date.now();
  const query = parseSearchQuery(options.search);
  const searching = query.phrases.length > 0 || query.words.length > 0;
  const scopedProjects =
    projectIds && projectIds.size > 0 ? projects.filter((p) => projectIds.has(p.id)) : projects;
  const names = new Map(scopedProjects.map((p) => [p.id, p.name]));
  const kept = threads
    .filter((t) => {
      const state = options.state(t);
      if (!names.has(t.workspaceId) || !inState(t, state, filter)) return false;
      return searching || isFrom(t, state, filter, mode);
    })
    .filter((t) =>
      matchesSearch(t, names.get(t.workspaceId), options.words?.(t), query, options.written),
    )
    .sort(byActivity);
  const everywhere = searching || filter === "archived";
  const snoozed = kept.filter((t) => isSnoozed(t, now)).sort(bySnoozeWake);
  const listed = kept.filter((t) => !t.settled && !t.archived && !isSnoozed(t, now));
  const groups = scopedProjects.map((project) => ({
    project,
    threads: listed.filter((t) => t.workspaceId === project.id && t.origin !== null),
  }));
  const narrowed = searching || (filter !== "all" && filter !== "mode");
  return {
    groups: narrowed ? groups.filter((g) => g.threads.length > 0) : groups,
    earlier: listed.filter((t) => t.origin === null),
    snoozed,
    settled: kept.filter((t) => t.settled && !t.archived),
    archived: everywhere ? kept.filter((t) => t.archived) : [],
  };
}

/**
 * Sorts every conversation into flat T3-style sections: Drafts, Pinned, Active,
 * Working, Snoozed, Earlier, Settled, Archived.
 */
export function arrangeFlat(
  threads: ThreadSummary[],
  projects: Workspace[],
  options: ArrangeOptions,
): RailFlat {
  const { filter, mode, projectIds } = options;
  const now = options.now ?? Date.now();
  const query = parseSearchQuery(options.search);
  const searching = query.phrases.length > 0 || query.words.length > 0;
  const scopedProjects =
    projectIds && projectIds.size > 0 ? projects.filter((p) => projectIds.has(p.id)) : projects;
  const names = new Map(scopedProjects.map((p) => [p.id, p.name]));
  const kept = threads
    .filter((t) => {
      const state = options.state(t);
      if (!names.has(t.workspaceId) || !inState(t, state, filter)) return false;
      return searching || isFrom(t, state, filter, mode);
    })
    .filter((t) =>
      matchesSearch(t, names.get(t.workspaceId), options.words?.(t), query, options.written),
    );

  const everywhere = searching || filter === "archived";
  const archived = everywhere
    ? kept.filter((t) => t.archived).sort((a, b) => b.activeAt - a.activeAt)
    : [];
  const settled = kept
    .filter((t) => t.settled && !t.archived)
    .sort((a, b) => b.activeAt - a.activeAt);
  const snoozed = kept.filter((t) => isSnoozed(t, now)).sort(bySnoozeWake);
  const live = kept.filter((t) => !t.settled && !t.archived && !isSnoozed(t, now));

  const drafts: ThreadSummary[] = [];
  const pinned: ThreadSummary[] = [];
  const active: ThreadSummary[] = [];
  const working: ThreadSummary[] = [];
  const earlier: ThreadSummary[] = [];

  for (const t of live) {
    const s = options.state(t);
    if (t.origin === null && !t.pinned) {
      earlier.push(t);
      continue;
    }
    if (t.state === null && t.draftText && !t.pinned) {
      drafts.push(t);
      continue;
    }
    if (t.pinned) {
      pinned.push(t);
      continue;
    }
    if (isBackgroundWorking(s) && !searching && filter !== "working") {
      working.push(t);
      continue;
    }
    active.push(t);
  }

  drafts.sort((a, b) => b.activeAt - a.activeAt);
  pinned.sort(byOrderOrActivity);
  active.sort(byOrderOrActivity);
  working.sort((a, b) => b.activeAt - a.activeAt);
  earlier.sort((a, b) => b.activeAt - a.activeAt);

  return { drafts, pinned, active, working, snoozed, earlier, settled, archived };
}

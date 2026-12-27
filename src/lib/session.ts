import type {
  AsideMessage,
  BuildTool,
  KeptFrame,
  Layout,
  PanelState,
  ResearchPlace,
  SessionState,
  TalkFilter,
  TalkState,
} from "./contracts";

/** One width for every workspace, so nothing in the sidebar moves when changing between them. */
const RAIL = 236;

const panels: Record<Layout, PanelState> = {
  browse: {
    rail: RAIL,
    railOpen: true,
    right: 420,
    left: 420,
    rightPanel: null,
    otherPanel: null,
    bottom: 240,
    bottomOpen: false,
    split: 0.5,
  },
  research: {
    rail: RAIL,
    railOpen: true,
    right: 540,
    left: 540,
    rightPanel: "notebook",
    otherPanel: null,
    bottom: 240,
    bottomOpen: false,
    split: 0.5,
  },
  build: {
    rail: RAIL,
    railOpen: true,
    right: 420,
    left: 420,
    rightPanel: null,
    otherPanel: null,
    bottom: 260,
    bottomOpen: false,
    split: 0.5,
  },
};

const talk: TalkState = {
  threadId: null,
  filter: "mode",
  provider: null,
  model: null,
  effort: null,
};

export function defaultSession(): SessionState {
  return {
    version: 1,
    layout: "browse",
    activeTabId: null,
    splitTabId: null,
    talks: { browse: { ...talk }, research: { ...talk }, build: { ...talk } },
    openNotebookId: null,
    openNoteId: null,
    notebookFull: false,
    research: { id: null, view: "desk", sourceId: null, beside: [], list: "sources" },
    openFiles: [],
    activeFile: null,
    previewUrl: null,
    drafts: {},
    aside: [],
    buildTool: null,
    buildFrames: {},
    youTime: null,
    panels: structuredClone(panels),
  };
}

const LIMITS = {
  rail: [180, 360],
  right: [300, 900],
  bottom: [120, 700],
  split: [0.2, 0.8],
} as const;

function clamp(value: unknown, key: keyof typeof LIMITS, fallback: number): number {
  const [low, high] = LIMITS[key];
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(high, Math.max(low, value))
    : fallback;
}

const TOOLS: BuildTool[] = ["browser", "files", "editor", "changes", "terminal", "preview"];

const FILTERS: TalkFilter[] = [
  ...(["mode", "all", "browse", "research", "build"] as const),
  ...(["needs", "working", "unread", "favorites", "settled", "archived"] as const),
];
const PROVIDERS: TalkState["provider"][] = ["claude", "codex", "grok", "gemini", "kimi"];

const textOf = (v: unknown) => (typeof v === "string" && v ? v : null);

function normalizeTalk(saved: Partial<TalkState> | null | undefined): TalkState {
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  const provider = PROVIDERS.find((p) => p === saved?.provider) ?? null;
  return {
    threadId: text(saved?.threadId),
    filter: FILTERS.find((f) => f === saved?.filter) ?? "mode",
    provider,
    // Both belong to the provider they were chosen with.
    model: provider && text(saved?.model),
    effort: provider && text(saved?.effort),
    ...(provider && typeof saved?.fast === "boolean" ? { fast: saved.fast } : {}),
  };
}

/** Without an open research there is only the home and the browser. */
function normalizeResearch(saved: Partial<ResearchPlace> | null | undefined): ResearchPlace {
  const base = defaultSession().research;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  const id = text(saved?.id);
  const page = saved?.view === "page";
  if (!id) return { ...base, view: page ? "page" : "desk" };
  const sourceId = text(saved?.sourceId);
  const beside = Array.isArray(saved?.beside) ? saved.beside.filter(text).slice(0, 3) : [];
  const reads = saved?.view === "reader" && sourceId;
  const compares = saved?.view === "compare" && beside.length > 1;
  const list = saved?.list === "highlights" || saved?.list === "tabs" ? saved.list : "sources";
  const view = page ? "page" : reads ? "reader" : compares ? "compare" : "desk";
  return { id, view, sourceId, beside, list };
}

/** As many messages can be put aside. */
export const MAX_ASIDE = 100;

const normalizeAside = (saved: unknown): AsideMessage[] =>
  (Array.isArray(saved) ? (saved as Partial<AsideMessage>[]) : [])
    .filter(
      (m): m is AsideMessage =>
        typeof m?.id === "string" && typeof m.text === "string" && Array.isArray(m.attachments),
    )
    .slice(0, MAX_ASIDE)
    .map((m) => ({ ...m, at: typeof m.at === "number" ? m.at : 0 }));

/** So many conversations keep what stood open beside them. */
export const MAX_FRAMES = 60;

function normalizeFrames(saved: unknown): Record<string, KeptFrame> {
  if (!saved || typeof saved !== "object") return {};
  const kept = Object.entries(saved as Record<string, Partial<KeptFrame> | null>).slice(
    -MAX_FRAMES,
  );
  return Object.fromEntries(
    kept.map(([id, frame]) => {
      const tools = Array.isArray(frame?.tools) ? frame.tools.filter((t) => TOOLS.includes(t)) : [];
      const at = (n: unknown) => (typeof n === "number" && n in tools ? n : null);
      const active = at(frame?.active) ?? (tools.length ? 0 : null);
      const split = at(frame?.split);
      return [
        id,
        {
          ...{ tools, active, split: split === active ? null : split },
          ...{ panel: frame?.panel === true, maximized: frame?.maximized === true },
          ...{ terminal: frame?.terminal === true, details: frame?.details === true },
        },
      ];
    }),
  );
}

/** Restores saved state, repairing anything missing or out of range. */
export function normalizeSession(saved: Partial<SessionState> | null): SessionState {
  const base = defaultSession();
  if (saved?.version !== 1) return base;
  const known = Object.keys(base) as (keyof SessionState)[];
  const merged: SessionState = {
    ...base,
    // Fields from earlier versions are dropped here.
    ...Object.fromEntries(known.filter((k) => k in saved).map((k) => [k, saved[k]])),
    drafts: saved.drafts ?? {},
    aside: normalizeAside(saved.aside),
    openFiles: saved.openFiles ?? [],
    buildFrames: normalizeFrames(saved.buildFrames),
    panels: base.panels,
    research: normalizeResearch(saved.research),
    youTime: saved.youTime ? { from: textOf(saved.youTime.from) } : null,
    talks: {
      browse: normalizeTalk(saved.talks?.browse),
      research: normalizeTalk(saved.talks?.research),
      build: normalizeTalk(saved.talks?.build),
    },
  };
  if (!(merged.layout in base.panels) || merged.youTime) merged.layout = "browse";
  if (merged.splitTabId === merged.activeTabId) merged.splitTabId = null;
  if (!TOOLS.includes(merged.buildTool as BuildTool)) merged.buildTool = null;
  for (const layout of Object.keys(base.panels) as Layout[]) {
    const from = { ...base.panels[layout], ...saved.panels?.[layout] };
    const panel = (value: unknown) =>
      layout !== "build" && (value === "notebook" || value === "agent") ? value : null;
    merged.panels[layout] = {
      ...from,
      rightPanel: panel(from.rightPanel),
      otherPanel: panel(from.otherPanel) === panel(from.rightPanel) ? null : panel(from.otherPanel),
      left: clamp(from.left, "right", base.panels[layout].left),
      rail: clamp(from.rail, "rail", base.panels[layout].rail),
      right: clamp(from.right, "right", base.panels[layout].right),
      bottom: clamp(from.bottom, "bottom", base.panels[layout].bottom),
      split: clamp(from.split, "split", base.panels[layout].split),
    };
  }
  const { rail } = merged.panels[merged.layout];
  for (const panel of Object.values(merged.panels)) panel.rail = rail;
  return merged;
}

const OWN: Record<Layout, (keyof SessionState)[]> = {
  browse: ["activeTabId", "splitTabId"],
  research: ["research", "openNotebookId", "openNoteId", "notebookFull"],
  build: ["openFiles", "activeFile", "previewUrl", "drafts", "aside", "buildTool", "buildFrames"],
};
/** What a session keeps for one mode, over what another says about the rest. */
export function partOf(
  mode: Layout,
  from: SessionState,
  rest: Pick<SessionState, "talks" | "panels">,
): Partial<SessionState> {
  const own = Object.fromEntries(OWN[mode].map((key) => [key, structuredClone(from[key])]));
  return {
    ...own,
    talks: { ...rest.talks, [mode]: { ...from.talks[mode] } },
    panels: { ...rest.panels, [mode]: { ...from.panels[mode] } },
  };
}

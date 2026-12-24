import type { Layout, PanelState, SessionState } from "./contracts";

const panels: Record<Layout, PanelState> = {
  browse: {
    rail: 220,
    railOpen: true,
    right: 380,
    rightPanel: null,
    bottom: 240,
    bottomOpen: false,
    split: 0.5,
  },
  research: {
    rail: 220,
    railOpen: true,
    right: 400,
    rightPanel: "notebook",
    bottom: 240,
    bottomOpen: false,
    split: 0.5,
  },
  build: {
    rail: 240,
    railOpen: true,
    right: 420,
    rightPanel: "agent",
    bottom: 260,
    bottomOpen: true,
    split: 0.55,
  },
};

export function defaultSession(): SessionState {
  return {
    version: 1,
    layout: "browse",
    activeTabId: null,
    splitTabId: null,
    openNoteId: null,
    openFiles: [],
    activeFile: null,
    previewUrl: null,
    composer: { text: "", attachments: [], detachedRunId: null },
    drafts: {},
    buildView: { main: "browser", side: null },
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

/** Restores saved state, repairing anything missing or out of range. */
export function normalizeSession(saved: Partial<SessionState> | null): SessionState {
  const base = defaultSession();
  if (saved?.version !== 1) return base;
  const merged: SessionState = {
    ...base,
    ...saved,
    composer: {
      text: saved.composer?.text ?? "",
      attachments: saved.composer?.attachments ?? [],
      detachedRunId: saved.composer?.detachedRunId ?? null,
    },
    drafts: saved.drafts ?? {},
    openFiles: saved.openFiles ?? [],
    panels: base.panels,
  };
  if (!(merged.layout in base.panels)) merged.layout = "browse";
  if (merged.splitTabId === merged.activeTabId) merged.splitTabId = null;
  const views = ["browser", "editor", "preview"];
  const { main, side } = { ...base.buildView, ...saved.buildView };
  merged.buildView = {
    main: views.includes(main) ? main : "browser",
    side: side && side !== main && views.includes(side) ? side : null,
  };
  for (const layout of Object.keys(base.panels) as Layout[]) {
    const from = { ...base.panels[layout], ...saved.panels?.[layout] };
    merged.panels[layout] = {
      ...from,
      rail: clamp(from.rail, "rail", base.panels[layout].rail),
      right: clamp(from.right, "right", base.panels[layout].right),
      bottom: clamp(from.bottom, "bottom", base.panels[layout].bottom),
      split: clamp(from.split, "split", base.panels[layout].split),
    };
  }
  return merged;
}

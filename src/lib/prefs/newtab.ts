import { fill, oneOf, within } from "./fill";

export const WIDGETS = [
  "clock",
  "search",
  "sites",
  "calendar",
  "weather",
  "notes",
  "tasks",
  "notebooks",
  "projects",
  "agents",
  "bookmarks",
  "timer",
  "closed",
] as const;
export type WidgetKind = (typeof WIDGETS)[number];

/** Placed on a grid of 12 columns. Rows are as high as a column is wide, up to 80 pixels. */
export interface Widget {
  id: string;
  kind: WidgetKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** How solid its background is, 0 (none) to 1. */
  fill: number;
  /** What only this kind of widget has. Its component checks it. */
  options: Record<string, unknown>;
}

export interface Backdrop {
  /** "sky" is the start screen's, with the time and the weather. */
  kind: "theme" | "sky" | "color" | "gradient" | "picture";
  /** One "#rrggbb", or two or three for a gradient. */
  colors: string[];
  angle: number;
  /** The name of a stored picture, never a path. */
  picture: string | null;
  /** 0 to 40 pixels. */
  blur: number;
  /** 0.3 to 1.5. */
  brightness: number;
}

export interface NewTabLayout {
  id: string;
  name: string;
  backdrop: Backdrop;
  widgets: Widget[];
}

export interface NewTabPrefs {
  current: NewTabLayout;
  saved: NewTabLayout[];
}

export const BACKDROP: Backdrop = {
  kind: "theme",
  colors: [],
  angle: 180,
  picture: null,
  blur: 0,
  brightness: 1,
};

/** Quiet on purpose: the time, a place to type, and the sites you chose. */
export const NEW_TAB: NewTabPrefs = {
  current: {
    id: "default",
    name: "Nagi",
    backdrop: BACKDROP,
    widgets: [
      { id: "clock", kind: "clock", x: 2, y: 1, w: 8, h: 2, fill: 0, options: {} },
      { id: "search", kind: "search", x: 3, y: 3, w: 6, h: 1, fill: 0, options: {} },
      { id: "sites", kind: "sites", x: 2, y: 4, w: 8, h: 1, fill: 0, options: {} },
    ],
  },
  saved: [],
};

function layout(saved: unknown, base: NewTabLayout): NewTabLayout {
  const from = fill(base, saved);
  const backdrop = fill(BACKDROP, from.backdrop);
  const picture = (saved as NewTabLayout | null)?.backdrop?.picture;
  const seen = new Set<string>();
  return {
    ...from,
    name: from.name.slice(0, 60),
    backdrop: {
      ...backdrop,
      kind: oneOf(["theme", "sky", "color", "gradient", "picture"], backdrop.kind, "theme"),
      colors: backdrop.colors.filter((c) => /^#[\da-f]{6}$/i.test(c)).slice(0, 3),
      picture: typeof picture === "string" && /^[\w-]+\.\w+$/.test(picture) ? picture : null,
      blur: within(0, 40, backdrop.blur),
      brightness: within(0.3, 1.5, backdrop.brightness),
    },
    widgets: from.widgets
      // One of each kind: they share their notes, tasks and timer.
      .filter((w) => w && typeof w.id === "string" && WIDGETS.includes(w.kind))
      .filter((w) => {
        if (seen.has(w.id) || seen.has(w.kind)) return false;
        seen.add(w.id).add(w.kind);
        return true;
      })
      .map((w) => {
        const size = Math.round(within(1, 12, Number(w.w) || 1));
        return {
          id: w.id,
          kind: w.kind,
          w: size,
          x: Math.round(within(0, 12 - size, Number(w.x) || 0)),
          y: Math.round(within(0, 60, Number(w.y) || 0)),
          h: Math.round(within(1, 8, Number(w.h) || 1)),
          fill: within(0, 1, Number(w.fill) || 0),
          options: w.options && typeof w.options === "object" ? w.options : {},
        };
      }),
  };
}

export function normalizeNewTab(saved: unknown): NewTabPrefs {
  const from = saved as Partial<NewTabPrefs> | null | undefined;
  const base = NEW_TAB.current;
  return {
    current: from?.current ? layout(from.current, base) : base,
    saved: Array.isArray(from?.saved) ? from.saved.map((l) => layout(l, base)) : [],
  };
}

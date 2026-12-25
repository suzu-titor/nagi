/** Where everything stands, for every way the window can be arranged. */
import { describe, expect, it } from "vitest";
import {
  FRAME,
  type Frame,
  moveTabs,
  normalizeFrame,
  SIDES,
  sidebarSide,
  TAB_PLACES,
} from "../../lib/prefs/frame";
import { RAIL } from "../apps/model";
import {
  GUTTER,
  NARROW,
  type PanelName,
  panelsOpen,
  planColumns,
  railGap,
  withPanel,
} from "./panels";

const SIDEBAR = 236;
const PANEL = 420;
/** The least a page is left with. */
const PAGE = 360;

describe("every arrangement", () => {
  const cases = TAB_PLACES.flatMap((tabs) =>
    SIDES.flatMap((apps) =>
      SIDES.flatMap((ask) =>
        SIDES.flatMap((notebook) =>
          [false, true].flatMap((askOpen) =>
            [false, true].flatMap((notebookOpen) =>
              [false, true].map((sidebarOpen) => ({
                ...{ tabs, apps, ask, notebook },
                ...{ askOpen, notebookOpen, sidebarOpen },
              })),
            ),
          ),
        ),
      ),
    ),
  );

  it("covers tabs, rail, both panel sides and what is open", () => {
    expect(cases).toHaveLength(3 * 2 * 2 * 2 * 2 * 2 * 2);
  });

  for (const window of [700, 1280, 1900]) {
    it(`stands as chosen in a window ${window} wide`, () => {
      // The rail takes its own width and the desk's margin on the other side.
      const width = window - RAIL - GUTTER;
      for (const c of cases) {
        const sides = { agent: c.ask, notebook: c.notebook };
        const sidebar = c.tabs === "top" ? FRAME.sidebar : c.tabs;
        let open: PanelName[] = [];
        if (c.notebookOpen) open = withPanel(open, "notebook", true, sides);
        if (c.askOpen) open = withPanel(open, "agent", true, sides);

        // One to a side: on the same side the one opened last has taken the other's place.
        const together = c.askOpen && c.notebookOpen && c.ask !== c.notebook;
        const expected = c.askOpen ? (together ? ["agent", "notebook"] : ["agent"]) : null;
        expect(open, JSON.stringify(c)).toEqual(expected ?? (c.notebookOpen ? ["notebook"] : []));
        // A narrow window shows one pane at a time, so there is nothing to add up.
        if (width < NARROW) continue;

        const gap = railGap(c.apps, sidebar);
        const plan = planColumns({
          width,
          sidebar: c.sidebarOpen ? { side: sidebar, width: SIDEBAR } : null,
          panels: open.map((name) => ({ name, side: sides[name], width: PANEL })),
          gap,
        });
        const said = JSON.stringify({ window, ...c, plan });
        const panels = plan.panels.reduce((sum, p) => sum + p.width, 0);
        const columns = plan.panels.length + (plan.sidebar ? 1 : 0);
        const taken = plan.sidebar + panels + columns * GUTTER + (plan.sidebar ? gap : 0);
        expect(plan.page + taken, said).toBe(width);
        expect(plan.page, said).toBeGreaterThanOrEqual(PAGE);
        expect(
          plan.panels.map((p) => p.name),
          said,
        ).toEqual(open.slice(0, plan.panels.length));
        for (const p of plan.panels) expect(p.width, said).toBeGreaterThanOrEqual(300);
        if (plan.sidebar) expect(plan.sidebar, said).toBeGreaterThanOrEqual(180);

        // From the left: the sidebar outside, then a panel, the page, a panel, the sidebar.
        const at = (column: string) => plan.order.indexOf(column as never);
        if (plan.sidebar) {
          expect(at("sidebar"), said).toBe(sidebar === "left" ? 0 : plan.order.length - 1);
        }
        for (const p of plan.panels) {
          const before = at(p.name) < at("page");
          expect(before ? "left" : "right", said).toBe(p.side);
        }
        // The sidebar only steps aside when there is a panel to make room for.
        if (c.sidebarOpen && !plan.sidebar) expect(open.length, said).toBeGreaterThan(0);
        // In a wide window nothing steps aside and nothing shrinks.
        if (window === 1900) {
          expect(plan.sidebar, said).toBe(c.sidebarOpen ? SIDEBAR : 0);
          expect(
            plan.panels.map((p) => p.width),
            said,
          ).toEqual(open.map(() => PANEL));
        }
      }
    });
  }

  it("makes a panel give way before the page, and the older one first", () => {
    const panels = [
      { name: "agent" as const, side: "right" as const, width: PANEL },
      { name: "notebook" as const, side: "left" as const, width: PANEL },
    ];
    const narrow = planColumns({ width: 900, sidebar: null, panels });
    expect(narrow.panels.map((p) => p.name)).toEqual(["agent"]);
    expect(narrow.page).toBeGreaterThanOrEqual(PAGE);
    // With the sidebar asked for, it stays and a panel goes instead.
    const sidebar = { side: "left" as const, width: SIDEBAR };
    const insisted = planColumns({ width: 1100, sidebar, panels, insist: true });
    expect(insisted.sidebar).toBeGreaterThan(0);
    expect(insisted.panels).toHaveLength(1);
    expect(insisted.page).toBeGreaterThanOrEqual(PAGE);
  });

  it("closes only what was asked, and keeps what has no room", () => {
    const sides = { agent: "right", notebook: "left" } as const;
    expect(panelsOpen("agent", "notebook", sides)).toEqual(["agent", "notebook"]);
    expect(withPanel(["agent", "notebook"], "agent", false, sides)).toEqual(["notebook"]);
    expect(panelsOpen("agent", "notebook", { agent: "left", notebook: "left" })).toEqual(["agent"]);
  });
});

describe("what 0.3.0 saved", () => {
  const old = (frame: object, apps: object = { side: "left" }) => normalizeFrame(frame, apps);

  it("keeps the sidebar's side and the rail's", () => {
    expect(old({ tabs: "side", sidebar: "right" }, { side: "left" })).toMatchObject({
      tabs: "right",
      sidebar: "right",
      apps: "left",
    });
    expect(old({ tabs: "side", sidebar: "left" }, { side: "right" })).toMatchObject({
      tabs: "left",
      apps: "right",
    });
  });

  it("keeps tabs along the top and where the sidebar was", () => {
    const frame = old({ tabs: "top", sidebar: "right" });
    expect(frame).toMatchObject({ tabs: "top", sidebar: "right" });
    expect(sidebarSide(frame)).toBe("right");
  });

  it("starts a new person with tabs on the left and apps and panels on the right", () => {
    expect(normalizeFrame(undefined)).toEqual(FRAME);
    expect(FRAME).toMatchObject({
      ...{ tabs: "left", apps: "right", ask: "right", notebook: "right" },
    });
  });

  it("reads its own settings back as they were", () => {
    const mine: Frame = {
      ...FRAME,
      ...{ tabs: "top", sidebar: "right", apps: "left", ask: "left", compactTabs: true },
    };
    expect(normalizeFrame(mine, { side: "right" })).toEqual(mine);
  });

  it("leaves the sidebar where it was when the tabs go up", () => {
    const right = { ...FRAME, ...moveTabs(FRAME, "right") };
    expect(right.sidebar).toBe("right");
    expect(sidebarSide({ ...right, ...moveTabs(right, "top") })).toBe("right");
  });
});

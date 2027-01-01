// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  session,
  setSession,
  setSettings,
  setTabs,
  setWorkspace,
  setWorkspaces,
} from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { FRAME } from "../../lib/prefs/frame";
import { defaultSession } from "../../lib/session";
import { SETTINGS } from "../../lib/settings";
import { MenuHost } from "../../ui";
import { openLink } from "../settings/startup";
import { askWhetherHere, attachT3 } from "../t3";
import { goToLayout, showPage } from "./navigate";
import { Shell } from "./Shell";
import type { ShellActions, ShellPanes } from "./types";
import { focusedTabId, peek, setPeek } from "./view";

const core = vi.hoisted(() => ({
  calls: [] as { command: string; args: unknown }[],
  selected: null as string | null,
  pointer: null as [number, number] | null,
  hears: {} as Record<string, (what: unknown) => void>,
}));

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async (command: string, args?: Record<string, unknown>) => {
    core.calls.push({ command, args });
    if (command === "t3_here" || command === "t3_ready") return true;
    if (command === "t3_status" || command === "t3_ensure")
      return { state: "ready", message: null };
    if (command === "browser_read") {
      const text = args?.scope === "selection" ? core.selected : "High water at four.";
      if (!text) return null;
      return {
        ...{ id: "c1", tabId: args?.id, scope: args?.scope, omitted: 0 },
        source: { url: "https://example.com/", title: "Tides", capturedAt: 1 },
        blocks: [{ id: "b1", kind: "paragraph", text }],
      };
    }
    if (command === "frame_pointer") return core.pointer;
    if (command === "rail_load") return { projects: [], threads: [] };
    return command.endsWith("_list") || command === "t3_threads" ? [] : null;
  }),
  on: vi.fn(async (event: string, hear: (what: unknown) => void) => {
    core.hears[event] = hear;
    return () => {};
  }),
  AppError: class AppError extends Error {},
}));

const harbour: Workspace = {
  ...{ id: "harbour", name: "Harbour tides", path: "/projects/harbour", trusted: true },
  ...{ createdAt: 1, lastOpenedAt: 1 },
};
const tab = (id: string, url: string, position: number) => ({
  ...{ id, workspaceId: "harbour", url, title: id, position },
  ...{ pinned: false, scrollY: 0, lastActiveAt: 1 },
});

const panes = new Proxy({} as ShellPanes, {
  get: (_, name) => () => <div>{name === "browser" ? "The page" : null}</div>,
});
const actions = new Proxy({} as ShellActions, { get: () => vi.fn(async () => {}) });

function resize(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  fireEvent(window, new Event("resize"));
}

async function open(width = 1440) {
  await askWhetherHere();
  resize(width);
  setWorkspace(harbour);
  setWorkspaces([harbour]);
  setTabs(
    reconcile([tab("tides", "https://example.com/", 0), tab("maps", "https://maps.test/", 1)]),
  );
  setSession(reconcile({ ...defaultSession(), layout: "build", activeTabId: "tides" }));
  render(() => (
    <>
      <Shell panes={panes} actions={actions} onSettings={() => {}} />
      <MenuHost />
    </>
  ));
  await screen.findByRole("region", { name: "Build" });
}
const sent = (command: string) => core.calls.filter((c) => c.command === command);
const ADD = "Add this page to your message";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  core.calls.length = 0;
  core.selected = null;
  core.pointer = null;
});
afterEach(() => {
  cleanup();
  setSettings(null);
});

describe("A page beside Build", () => {
  it("opens there, and Build stays", async () => {
    await open();
    expect(focusedTabId()).toBeNull();
    expect(screen.queryByText("The page")).toBeNull();
    void showPage(null, "tides", actions);
    expect(session.layout).toBe("build");
    expect(await screen.findByText("The page")).toBeTruthy();
    expect(focusedTabId()).toBe("tides");
  });

  it("comes and goes with the button that is the split view in Browse", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Show a page beside Build" }));
    expect(await screen.findByText("The page")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide the page beside Build" }));
    await waitFor(() => expect(screen.queryByText("The page")).toBeNull());
    expect(session.layout).toBe("build");
  });

  it("shows what is opened from the history or another program", async () => {
    await open();
    await openLink("https://mail.test/", actions);
    expect(session.layout).toBe("build");
    expect(await screen.findByText("The page")).toBeTruthy();
  });

  it("goes to Browse where the window has no room for both", async () => {
    await open(900);
    void showPage(null, "tides", actions);
    expect(session.layout).toBe("browse");
  });

  it("puts the page into the message that is on screen, and sends nothing", async () => {
    await open();
    expect(screen.queryByRole("button", { name: ADD })).toBeNull();
    void showPage(null, "tides", actions);
    fireEvent.click(await screen.findByRole("button", { name: ADD }));
    await waitFor(() => expect(sent("t3_go")).toHaveLength(1));
    const { draft, ...where } = (sent("t3_go")[0] as { args: unknown }).args as {
      draft: { message: string; attachments: { text?: string }[] };
    };
    expect(where).toEqual({ workspaceId: "harbour", here: true });
    expect(draft.message).toContain("https://example.com/");
    expect(JSON.stringify(draft.attachments)).toContain("High water at four.");
    expect(sent("t3_start")).toHaveLength(0);
  });

  it("takes only what is selected when something is", async () => {
    await open();
    core.selected = "Low water at ten.";
    void showPage(null, "tides", actions);
    fireEvent.click(await screen.findByRole("button", { name: ADD }));
    await waitFor(() => expect(sent("t3_go")).toHaveLength(1));
    const said = JSON.stringify(sent("t3_go")[0]?.args);
    expect(said).toContain("Low water at ten.");
    expect(said).not.toContain("High water");
  });

  it("keeps the same address field in every mode, and the tabs along the top", async () => {
    setSettings({ ...SETTINGS, frame: { ...FRAME, tabs: "top" } });
    await open();
    const address = document.querySelector("#nagi-address");
    expect(address).toBeTruthy();
    for (const layout of ["research", "browse", "build"] as const) {
      setSession("layout", layout);
      await waitFor(() => expect(document.querySelectorAll(".sh-toolbar")).toHaveLength(1));
      expect(document.querySelector("#nagi-address")).toBe(address);
      await waitFor(() => expect(document.querySelectorAll(".sh-strip")).toHaveLength(1));
    }
  });
});

describe("A sidebar that hides itself, while the mode changes", () => {
  const box = (width: number) => new DOMRect(1440 - width, 80, width, 800);
  const ready = (is: boolean) => core.hears["t3:view"]?.({ ready: is });
  beforeEach(async () => {
    await attachT3();
    ready(true);
    // Nothing has a size here, and a page without one is not shown.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => box(240));
    setSettings({ ...SETTINGS, frame: { ...FRAME, compact: true, sidebar: "right" } });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setPeek(null);
  });
  const rail = () => document.getElementById("nagi-rail");
  const order = () =>
    core.calls.filter((c) => ["t3_peek", "t3_show"].includes(c.command)).slice(0, 2);

  it("is out in Build before Build is seen", async () => {
    await open();
    goToLayout("research");
    await waitFor(() => expect(rail()).toBeNull());
    setPeek("pointer");
    await waitFor(() => expect(rail()).not.toBeNull());
    core.calls.length = 0;
    goToLayout("build");
    // Until Build's page is there, its place is held, with the switch in it.
    const held = document.querySelector<HTMLElement>(".t3-side[data-over]");
    expect(held?.querySelector("[data-modes]")).toBeTruthy();
    await waitFor(() => expect(order()).toHaveLength(2));
    expect(order()[0]).toEqual({ command: "t3_peek", args: { out: true, now: true } });
    expect(order()[1]?.command).toBe("t3_show");
  });

  it("keeps its place while Build is still loading, until the pointer leaves it", async () => {
    await open();
    goToLayout("research");
    const held = () => document.querySelector<HTMLElement>(".t3-side[data-over]");
    const told = () => sent("t3_peek").map((c) => c.args);
    for (const stays of [true, false]) {
      ready(false);
      setPeek("pointer");
      core.calls.length = 0;
      goToLayout("build");
      await waitFor(() => expect(sent("t3_show").length).toBeGreaterThan(0));
      expect(held()).toBeTruthy();
      expect(told()).toEqual([]);
      if (!stays) fireEvent.pointerLeave(held() as HTMLElement);
      expect(!!held()).toBe(stays);
      ready(true);
      await waitFor(() => expect(told()[0]).toEqual({ out: stays, now: true }));
      goToLayout("research");
    }
  });

  it("is away in Build when it was away", async () => {
    await open();
    goToLayout("research");
    core.calls.length = 0;
    goToLayout("build");
    expect(document.querySelector(".t3-side")).toBeNull();
    await waitFor(() => expect(order()[0]?.args).toEqual({ out: false, now: true }));
  });

  it("is out at once where Build's list was, and does not slide in", async () => {
    await open();
    core.calls.length = 0;
    setPeek("pointer");
    goToLayout("browse");
    await waitFor(() => expect(rail()).not.toBeNull());
    expect(document.querySelector<HTMLElement>(".ui-drawer-panel")?.style.translate).toBe("");
    const holes = () => sent("frame_hole").map((c) => c.args as { hole: { width: number } | null });
    await waitFor(() => expect(holes().find((one) => one.hole)?.hole?.width).toBe(240));
    expect(peek()).toBe("pointer");
  });

  it("goes if the pointer left while the mode changed", async () => {
    await open();
    core.pointer = [20, 400];
    setPeek("pointer");
    goToLayout("browse");
    await waitFor(() => expect(rail()).not.toBeNull());
    await waitFor(() => expect(rail()).toBeNull(), { timeout: 3000 });
  });

  it("goes too when it was last heard of in it", async () => {
    await open();
    core.pointer = [20, 400];
    setPeek("pointer");
    goToLayout("browse");
    await waitFor(() => expect(rail()).not.toBeNull());
    fireEvent.pointerEnter(document.querySelector(".sh-edge") as HTMLElement);
    await waitFor(() => expect(rail()).toBeNull(), { timeout: 3000 });
  });

  it("stays while the pointer is in it", async () => {
    await open();
    core.pointer = [1300, 700];
    setPeek("pointer");
    goToLayout("browse");
    await new Promise((done) => setTimeout(done, 900));
    expect(rail()).not.toBeNull();
  });

  it("stays when the page gets the keyboard, unless the pointer is out there too", async () => {
    await open();
    core.pointer = [1300, 700];
    setPeek("pointer");
    goToLayout("browse");
    await waitFor(() => expect(rail()).not.toBeNull());
    window.dispatchEvent(new Event("blur"));
    await new Promise((done) => setTimeout(done, 400));
    expect(rail()).not.toBeNull();
    core.pointer = [20, 400];
    window.dispatchEvent(new Event("blur"));
    await waitFor(() => expect(rail()).toBeNull(), { timeout: 3000 });
  });
});

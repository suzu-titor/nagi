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
import { askWhetherHere } from "../t3";
import { showPage } from "./navigate";
import { Shell } from "./Shell";
import type { ShellActions, ShellPanes } from "./types";
import { focusedTabId } from "./view";

const core = vi.hoisted(() => ({
  calls: [] as { command: string; args: unknown }[],
  selected: null as string | null,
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
    if (command === "rail_load") return { projects: [], threads: [] };
    return command.endsWith("_list") || command === "t3_threads" ? [] : null;
  }),
  on: vi.fn(async () => () => {}),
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

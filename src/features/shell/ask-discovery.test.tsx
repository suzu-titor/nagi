// @vitest-environment jsdom
/** Ask discovery (labelled button + shortcut + one-time article hint) and clickable project notices. */

import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createRoot } from "solid-js";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setRuntime,
  setSession,
  setSettings,
  setTabs,
  settings,
  setWorkspace,
  setWorkspaces,
} from "../../lib/app-state";
import type { Settings, Tab, Workspace } from "../../lib/contracts";
import { defaultSession } from "../../lib/session";
import { SETTINGS } from "../../lib/settings";
import { MessageNotices } from "../conversation/MessageNotices";
import { createMessage } from "../conversation/message";
import { onPages } from "../conversation/page";
import { patchDraft, setProviders } from "../conversation/state";
import { BrowseShell } from "./BrowseShell";
import { createShell } from "./controller";
import { type Bar, Toolbar } from "./Toolbar";
import type { ShellActions, ShellPanes } from "./types";

const browsing: Workspace = {
  id: "browsing",
  name: "Internet",
  path: null,
  trusted: false,
  createdAt: 1,
  lastOpenedAt: 1,
};

const articleTab: Tab = {
  id: "t1",
  workspaceId: "browsing",
  url: "https://example.org/harbour-guide",
  title: "Harbour guide",
  position: 0,
  pinned: false,
  scrollY: 0,
  lastActiveAt: 1,
};

const noop = () => {};
const panes: ShellPanes = {
  browser: () => <div data-testid="fake-page" />,
  notebook: () => <div />,
  conversation: () => <div data-testid="fake-ask" />,
  research: () => <div />,
  researchList: () => <div />,
  files: () => <div />,
  editor: () => <div />,
  changes: () => <div />,
  terminal: () => <div />,
  preview: () => <div />,
};

const actions: ShellActions = {
  openWorkspace: vi.fn(async () => {}),
  closeWorkspace: vi.fn(async () => {}),
  newTab: vi.fn(async () => {}),
  selectTab: vi.fn(async () => {}),
  closeTab: vi.fn(async () => {}),
  reopenTab: vi.fn(async () => {}),
  navigateInput: vi.fn(async () => {}),
  back: vi.fn(async () => {}),
  forward: vi.fn(async () => {}),
  reload: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  toggleBookmark: vi.fn(async () => {}),
  setTabPinned: vi.fn(async () => {}),
  keepSelection: vi.fn(async () => {}),
};

let savedSettings: Settings[] = [];

beforeEach(() => {
  savedSettings = [];
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: noop,
      removeEventListener: noop,
    }) as unknown as MediaQueryList;
  if (typeof ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  mockIPC(
    (command, args) => {
      if (command === "settings_save") {
        savedSettings.push((args as { settings: Settings }).settings);
        return null;
      }
      if (command === "space_list") return [];
      if (command === "bookmark_list") return [];
      return null;
    },
    { shouldMockEvents: true },
  );
  setSettings(structuredClone(SETTINGS));
  setWorkspaces([browsing]);
  setWorkspace(browsing);
  const s = defaultSession();
  s.activeTabId = articleTab.id;
  setSession(reconcile(s));
  setTabs(reconcile([articleTab]));
  setRuntime(
    reconcile({
      [articleTab.id]: {
        id: articleTab.id,
        url: articleTab.url,
        title: articleTab.title,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        favicon: null,
        live: true,
        audible: false,
        zoom: 1,
        error: null,
      },
    }),
  );
});

afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r));
  clearMocks();
  setProviders(null);
  setSettings(null);
});

describe("Ask discovery", () => {
  it("shows the Ask word and shortcut in the toolbar and shows the one-line article hint once", async () => {
    render(() => {
      const shell = createShell({ actions, onSettings: noop });
      return (
        <>
          <Toolbar shell={shell} {...(shell.bar() as Bar)} />
          <BrowseShell shell={shell} panes={panes} shown={true} />
        </>
      );
    });

    const askBtn = screen.getByRole("button", { name: "Ask Nagi" });
    expect(askBtn.textContent).toContain("Ask");
    expect(askBtn.getAttribute("title")).toContain("Ctrl+J");

    const hint = await screen.findByRole("note", { name: "Ask Nagi tip" });
    expect(hint.textContent).toContain("Ctrl+J");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss hint" }));
    await waitFor(() => expect(settings()?.general.askHintSeen).toBe(true));
    expect(screen.queryByRole("note", { name: "Ask Nagi tip" })).toBeNull();
    expect(savedSettings.at(-1)?.general.askHintSeen).toBe(true);
  });

  it("wires clickable Open one and Try a sample project actions when building without a project", () => {
    const openFolder = vi.fn();
    const openSample = vi.fn();
    onPages({
      others: () => [],
      chooseTabs: noop,
      continueInBuild: noop,
      openConversation: noop,
      showNote: noop,
      openHandoff: noop,
      openProject: async () => {},
      openFolder,
      openSample,
      trust: noop,
    });
    setProviders([]);
    patchDraft({ mode: "build", text: "" });

    let blockedVal: ReturnType<ReturnType<typeof createMessage>["blocked"]> = null;
    const dispose = createRoot((d) => {
      const msg = createMessage({
        page: { sending: () => false, prepare: async () => true } as never,
        onTrust: noop,
      });
      blockedVal = msg.blocked();
      return d;
    });
    dispose();

    render(() => <MessageNotices blocked={blockedVal} stranger={undefined} onPaste={noop} />);
    fireEvent.click(screen.getByRole("button", { name: "Open one" }));
    expect(openFolder).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Try a sample project" }));
    expect(openSample).toHaveBeenCalledOnce();
  });
});

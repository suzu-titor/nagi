// @vitest-environment jsdom
/** The welcome from its first word to the sample or browser, and what each step changes. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings } from "../../lib/app-state";
import type { BringSource } from "../../lib/commands/system";
import type { Settings } from "../../lib/contracts";
import { normalizeSettings } from "../../lib/settings";
import { ToastHost } from "../../ui";
import { setProviders } from "../providers";
import { likely, STEPS, SUNS, sayBrought } from "./model";
import { showWelcome, welcoming } from "./state";
import { Welcome } from "./Welcome";

const FIREFOX = { id: "firefox:a", browser: "Firefox", profile: null, bookmarks: 214, icon: null };
const CHROME = { id: "chrome:b", browser: "Chrome", profile: "Work", bookmarks: 9, icon: null };
let sources: BringSource[] = [];
let t3Here = false;
const STANDING = { lastId: null, archivedAt: null, removedAt: null, projects: [] };
let saved: Settings[] = [];
let took: unknown[] = [];
let savedSpaces: unknown[] = [];
let refuse = false;
let vaults: unknown[] = [];
let notes: Record<string, unknown>[] = [];
let had = 0;

beforeEach(() => {
  sources = [CHROME, FIREFOX];
  t3Here = false;
  saved = [];
  took = [];
  savedSpaces = [];
  refuse = false;
  vaults = [];
  notes = [];
  had = 0;
  setProviders(null);
  class Watcher {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Watcher);
  vi.stubGlobal("IntersectionObserver", Watcher);
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as never;
  mockIPC(
    (command, args) => {
      const given = args as Record<string, unknown>;
      if (command === "agent_providers") {
        return [
          {
            id: "claude",
            name: "Claude Code",
            available: true,
            version: "2.1.0",
            reason: null,
            readingReason: null,
            helpersReason: null,
            asksEdits: true,
            efforts: [],
            models: [],
            state: "connected",
            account: "alex@example.org",
            installed: true,
          },
        ];
      }
      if (command === "bring_sources") return sources;
      if (command === "bring_t3_here") return t3Here;
      if (command === "bring_vaults") return vaults;
      if (command === "space_open") return { id: `home-${given.id}` };
      if (command === "note_import") {
        notes.push(given);
        const here = given.again ? 0 : had;
        return {
          ...{ pages: here ? 0 : 12, notebooks: here ? 0 : 2, links: 0, files: 0 },
          ...{ leftOut: [], notebookId: null, had: here, tables: 0 },
        };
      }
      if (command === "bring_take") {
        if (refuse)
          throw { code: "unavailable", message: "Firefox's bookmarks could not be read." };
        took.push(given);
        return { bookmarks: 214, known: 2, visits: 1843 };
      }
      if (command === "space_list") {
        return [
          {
            id: "internet",
            name: "Internet",
            icon: "globe",
            tint: "mist",
            homeId: null,
            ...STANDING,
          },
          { id: "study", name: "Study", icon: "book", tint: "lamp", homeId: null, ...STANDING },
          {
            id: "work",
            name: "Work",
            icon: "briefcase",
            tint: "slate",
            homeId: null,
            ...STANDING,
          },
        ];
      }
      if (command === "space_save") {
        savedSpaces.push(given);
        return "custom-1";
      }
      if (command === "settings_save") saved.push(given.settings as Settings);
      if (command === "workspace_browsing") return { id: "browsing", name: "Internet", path: null };
      if (command === "workspace_create_sample")
        return {
          id: "sample",
          name: "Harbour tides",
          path: "C:\\samples\\Harbour tides",
          trusted: true,
        };
      if (command === "preview_start") return "http://127.0.0.1:41234/";
      if (command === "passwords_status") return { keeper: "none", stage: "idle" };
      if (command === "shield_status") return { on: true };
      return null;
    },
    { shouldMockEvents: true },
  );
});
afterEach(async () => {
  cleanup();
  await new Promise((done) => setTimeout(done));
  clearMocks();
  vi.unstubAllGlobals();
  setProviders(null);
  setSettings(null);
});

function open(welcomed = false) {
  setSettings(normalizeSettings({ welcomed }));
  const openWorkspace = vi.fn();
  const newTab = vi.fn();
  render(() => (
    <>
      <Welcome actions={{ openWorkspace, newTab } as never} />
      <ToastHost />
    </>
  ));
  return { openWorkspace, newTab };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

describe("who is welcomed", () => {
  it("is someone new, and nobody who was here before there was a welcome", () => {
    setSettings(normalizeSettings({ welcomed: false }));
    expect(welcoming()).toBe(true);
    setSettings(normalizeSettings({ theme: "dark" }));
    expect(welcoming()).toBe(false);
  });
  it("is also someone who asks for it again, until Skip all ends it", async () => {
    open(true);
    showWelcome();
    expect(welcoming()).toBe(true);
    press("Skip all");
    await waitFor(() => expect(welcoming()).toBe(false));
    expect(saved).toEqual([]);
  });
});

describe("the welcome", () => {
  it("has at most five steps, shows the living demo and name line, and opens the sample in one press", async () => {
    expect(STEPS.length).toBeLessThanOrEqual(5);
    const { openWorkspace, newTab } = open();
    expect(title()).toBe("Ask, research and build in one place");
    expect(screen.getByText(/calm that comes when the wind drops at sea/)).toBeTruthy();

    // Interactive living demo on step 1.
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    expect(screen.getByText("Passage highlighted on the page.")).toBeTruthy();

    // One-press sample project from first launch.
    press("Try the sample project");
    await waitFor(() => expect(openWorkspace).toHaveBeenCalledOnce());
    await waitFor(() => expect(newTab).toHaveBeenCalledWith("http://127.0.0.1:41234/"));
    expect(saved.at(-1)?.welcomed).toBe(true);
  });

  it("walks through assistants, detected imports, modes and finishes in the browser", async () => {
    t3Here = true;
    const { openWorkspace } = open();
    press("Begin");
    expect(title()).toBe("Connect an assistant");
    await screen.findByText("alex@example.org", { exact: false });
    expect(screen.getByRole("button", { name: "Skip all" })).toBeTruthy();

    press("Continue");
    expect(title()).toBe("Bring things along");
    const picked = await screen.findByRole<HTMLInputElement>("checkbox", { name: /Firefox/ });
    expect(picked.checked).toBe(true);
    await screen.findByText("T3 Code threads");

    press("Bring browser data");
    await screen.findByText(/214 bookmarks and 1,843 pages of history are in Nagi now/);
    expect(took).toEqual([{ sources: ["firefox:a"], what: { bookmarks: true, history: true } }]);

    press("Continue");
    expect(title()).toBe("Your modes");
    await screen.findByText("Study");
    press("+ Personal");
    await waitFor(() => expect(savedSpaces.length).toBe(1));

    press("Back");
    expect(title()).toBe("Bring things along");
    press("Continue");
    expect(title()).toBe("Your modes");
    press("Continue");

    expect(title()).toMatch(/^Good (morning|afternoon|evening)$/);
    press("Start browsing");
    await waitFor(() => expect(openWorkspace).toHaveBeenCalledOnce());
    expect(saved.at(-1)?.welcomed).toBe(true);
    expect(welcoming()).toBe(false);
  });

  const toTheSheet = async () => {
    open();
    press("Begin");
    await screen.findByText("Claude");
    press("Continue");
    expect(title()).toBe("Bring things along");
  };

  it("has every kind of thing in the open, also when nothing was found", async () => {
    sources = [];
    t3Here = false;
    await toTheSheet();
    await screen.findByText(/Nagi found no bookmarks in another browser/);
    expect(screen.queryByText("T3 Code threads")).toBeNull();
    expect(screen.getByRole("button", { name: "Bookmarks from a file…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose vault…: Obsidian" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose export…: Notion" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Bitwarden/ })).toBeTruthy();
  });

  it("brings a vault it found to Study, hidden from AI when that is wished", async () => {
    vaults = [{ name: "Field notes", path: "C:\\Field notes", brought: false }];
    await toTheSheet();
    const bring = await screen.findByRole("button", { name: "Bring over: Field notes" });
    fireEvent.click(screen.getByRole("switch", { name: /Hide the notes you bring/ }));
    fireEvent.click(bring);
    await screen.findByText("12 pages in 2 notebooks of Study.");
    expect(notes).toEqual([
      { workspaceId: "home-study", directory: "C:\\Field notes", hide: true, again: false },
    ]);
  });

  it("makes a second copy of pages that are here only when asked", async () => {
    vaults = [{ name: "Field notes", path: "C:\\Field notes", brought: true }];
    had = 12;
    await toTheSheet();
    await screen.findByText("In Nagi already");
    press("Bring what is new: Field notes");
    await screen.findByText("Those pages are in Nagi already.");
    press("Bring a second copy");
    await screen.findByText("12 pages in 2 notebooks of Study.");
    expect(notes.map((n) => n.again)).toEqual([false, true]);
  });

  it("says why nothing came on browser error, and lets the person go on", async () => {
    refuse = true;
    open();
    press("Begin");
    await screen.findByText("Claude");
    press("Continue");
    await screen.findByRole("checkbox", { name: /Firefox/ });
    press("Bring browser data");
    await screen.findByText("Firefox's bookmarks could not be read.");
    press("Not now");
    expect(title()).toBe("Your modes");
  });

  it("can be skipped at once from any step", async () => {
    open();
    press("Skip all");
    await waitFor(() => expect(saved.at(-1)?.welcomed).toBe(true));
  });

  it("keeps step 5 paper light beside light themes even at night", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 5, 15, 23, 0, 0));
      open();
      press("Begin");
      await screen.findByText("Claude");
      press("Continue");
      await waitFor(() => expect(title()).toBe("Bring things along"));
      await screen.findByRole("checkbox", { name: /Firefox/ });
      press("Not now");
      await waitFor(() => expect(title()).toBe("Your modes"));
      press("Continue");
      await waitFor(() => expect(title()).toBe("Good evening"));
      const sheet = document.querySelector(".wl-sheet") as HTMLElement;
      expect(sheet.style.colorScheme).toBe("light");
      expect(sheet.style.getPropertyValue("--sheet")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("its words", () => {
  it("count what came", () => {
    expect(sayBrought({ bookmarks: 1, known: 0, visits: 0 })).toBe("1 bookmark is in Nagi now.");
    expect(sayBrought({ bookmarks: 3, known: 1, visits: 0 })).toBe(
      "3 bookmarks are in Nagi now, and 1 was here already.",
    );
    expect(sayBrought({ bookmarks: 0, known: 5, visits: 0 })).toBe(
      "Those bookmarks were all here already.",
    );
    expect(sayBrought({ bookmarks: 0, known: 0, visits: 0 })).toBe("There was nothing to bring.");
  });
  it("offer the browser with the most in it", () => {
    expect(likely([CHROME, FIREFOX])).toEqual(["firefox:a"]);
    expect(likely([])).toEqual([]);
  });
  it("have a day over them that ends in the real one", () => {
    const { hello, bring, modes, done } = SUNS;
    expect(hello?.rising).toBe(true);
    expect(modes?.rising).toBe(false);
    expect(bring?.altitude).toBeGreaterThan(modes?.altitude ?? 90);
    expect(done).toBeNull();
  });
});

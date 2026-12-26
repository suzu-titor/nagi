// @vitest-environment jsdom
/** The welcome from its first word to the browser, and what each step changes. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSettings, settings } from "../../lib/app-state";
import type { BringSource } from "../../lib/commands/system";
import type { Settings } from "../../lib/contracts";
import { normalizeSettings } from "../../lib/settings";
import { ToastHost } from "../../ui";
import { likely, SUNS, sayBrought } from "./model";
import { showWelcome, welcoming } from "./state";
import { Welcome } from "./Welcome";

const FIREFOX = { id: "firefox:a", browser: "Firefox", profile: null, bookmarks: 214, icon: null };
const CHROME = { id: "chrome:b", browser: "Chrome", profile: "Work", bookmarks: 9, icon: null };
let sources: BringSource[] = [];
let saved: Settings[] = [];
let took: unknown[] = [];
let refuse = false;

beforeEach(() => {
  sources = [CHROME, FIREFOX];
  saved = [];
  took = [];
  refuse = false;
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
      if (command === "bring_sources") return sources;
      if (command === "bring_take") {
        if (refuse)
          throw { code: "unavailable", message: "Firefox's bookmarks could not be read." };
        took.push(given);
        return { bookmarks: 214, known: 2, visits: 1843 };
      }
      if (command === "settings_save") saved.push(given.settings as Settings);
      if (command === "workspace_browsing") return { id: "browsing", name: "Browsing", path: null };
      if (command === "passwords_status") return { keeper: "none", stage: "idle" };
      if (command === "shield_status") return { on: true };
      return null;
    },
    { shouldMockEvents: true },
  );
});
afterEach(async () => {
  cleanup();
  // Listeners are let go a moment after what listened has gone.
  await new Promise((done) => setTimeout(done));
  clearMocks();
  vi.unstubAllGlobals();
  setSettings(null);
});

function open(welcomed = false) {
  setSettings(normalizeSettings({ welcomed }));
  const openWorkspace = vi.fn();
  render(() => (
    <>
      <Welcome actions={{ openWorkspace } as never} />
      <ToastHost />
    </>
  ));
  return openWorkspace;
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
  it("is also someone who asks for it again, until it ends", async () => {
    open(true);
    showWelcome();
    expect(welcoming()).toBe(true);
    press("Skip setup");
    await waitFor(() => expect(welcoming()).toBe(false));
    // It had been finished before, so there is nothing to save.
    expect(saved).toEqual([]);
  });
});

describe("the welcome", () => {
  it("brings over what was picked, and says what came", async () => {
    open();
    expect(title()).toBe("Welcome to Nagi");
    press("Begin");
    expect(title()).toBe("Bring your things over");
    const picked = await screen.findByRole<HTMLInputElement>("checkbox", { name: /Firefox/ });
    expect(picked.checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Chrome/ }).checked).toBe(false);
    fireEvent.click(screen.getByRole("switch", { name: "History" }));
    press("Bring them over");
    await screen.findByText(/214 bookmarks and 1,843 pages of history are in Nagi now/);
    expect(took).toEqual([{ sources: ["firefox:a"], what: { bookmarks: true, history: false } }]);
    // Another browser is another thing to bring.
    fireEvent.click(screen.getByRole("checkbox", { name: /Chrome/ }));
    expect(screen.getByRole("button", { name: "Bring them over" })).toBeTruthy();
  });

  it("says why nothing came, and lets the person go on", async () => {
    refuse = true;
    open();
    press("Begin");
    await screen.findByRole("checkbox", { name: /Firefox/ });
    press("Bring them over");
    await screen.findByText("Firefox's bookmarks could not be read.");
    press("Not now");
    expect(title()).toBe("Where do your passwords live?");
  });

  it("goes on without another browser, and offers a file", async () => {
    sources = [];
    open();
    press("Begin");
    await screen.findByText(/Nagi found no bookmarks in another browser/);
    expect(screen.getByRole("button", { name: "Bookmarks from a file…" })).toBeTruthy();
    press("Continue");
    expect(title()).toBe("Where do your passwords live?");
  });

  it("has asked nothing of a manager until one is chosen, and keeps the choice", async () => {
    sources = [];
    open();
    press("Begin");
    await screen.findByRole("button", { name: "Continue" });
    press("Continue");
    expect(settings()?.privacy.passwords).toBe("none");
    fireEvent.click(screen.getByRole("radio", { name: /Proton Pass/ }));
    await waitFor(() => expect(saved.at(-1)?.privacy.passwords).toBe("protonpass"));
    // The core waits with the manager's own window until the welcome is over.
    expect(saved.at(-1)?.welcomed).toBe(false);
    press("Back");
    expect(title()).toBe("Bring your things over");
  });

  it("ends in the browser, and is not shown again", async () => {
    sources = [];
    const openWorkspace = open();
    press("Begin");
    await screen.findByRole("button", { name: "Continue" });
    for (let i = 0; i < 4; i += 1) press("Continue");
    press("Start browsing");
    await waitFor(() => expect(openWorkspace).toHaveBeenCalledOnce());
    expect(saved.at(-1)?.welcomed).toBe(true);
    expect(welcoming()).toBe(false);
  });

  it("can be skipped at once", async () => {
    open();
    press("Skip setup");
    await waitFor(() => expect(saved.at(-1)?.welcomed).toBe(true));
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
    const { hello, passwords, rest, done } = SUNS;
    expect(hello?.rising).toBe(true);
    expect(rest?.rising).toBe(false);
    expect(passwords?.altitude).toBeGreaterThan(rest?.altitude ?? 90);
    expect(done).toBeNull();
  });
});

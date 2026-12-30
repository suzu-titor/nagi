// @vitest-environment jsdom
/** What happens to unsaved writing when the window closes, and to a kept passage. */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { reconcile } from "solid-js/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { setHandoffs } from "./features/handoff/state";
import { editPage, openPage } from "./features/notebook/pages";
import { refreshDownloads } from "./features/settings/downloads/store";
import { setRail } from "./features/shell/rail";
import { saveSession, session, setTabs, setWorkspace } from "./lib/app-state";
import type { Note, Tab, ThreadSummary, Workspace } from "./lib/contracts";
import { onFlush } from "./lib/flush";
import { call, on } from "./lib/ipc";

vi.mock("./lib/ipc", async (original) => ({
  ...(await original<typeof import("./lib/ipc")>()),
  call: vi.fn(),
  on: vi.fn(),
}));

// The whole suite runs at once, and a slow computer needs longer than a second.
configure({ asyncUtilTimeout: 5_000 });

let commands: string[] = [];
let diskFull = false;
let close: () => void = () => {};
let capture: (selection: unknown) => void = () => {};
const quits = () => commands.filter((c) => c === "app_quit").length;

const page = (id: string) =>
  ({
    ...{ id, workspaceId: "w1", notebookId: "b", title: id, body: "" },
    ...{ sources: [], position: 0, createdAt: 1, updatedAt: 1 },
  }) as unknown as Note;

beforeEach(async () => {
  commands = [];
  diskFull = false;
  vi.mocked(call).mockImplementation((async (command: string) => {
    commands.push(command);
    if (command === "note_update" && diskFull) throw new Error("The disk is full.");
    if (command === "note_update") return { id: "", updatedAt: 2 };
    if (command === "settings_load") {
      return { theme: "light", greeting: "plain", shortcuts: [], pinnedSites: [], searchUrl: "" };
    }
    if (command === "note_create") return page("kept");
    return command.endsWith("_list") ? [] : null;
  }) as typeof call);
  vi.mocked(on).mockImplementation((async (event: string, run: (payload?: unknown) => void) => {
    if (event === "app:closing") close = run;
    if (event === "browser:capture") capture = run;
    return () => {};
  }) as typeof on);
  vi.stubGlobal("requestIdleCallback", () => 0);
  // Opening a project shows the whole shell, which measures itself.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  render(() => <App panes={{}} />);
  await waitFor(() => expect(commands).toContain("app_ready"));
});
afterEach(() => {
  cleanup();
  setWorkspace(null);
  vi.unstubAllGlobals();
});

describe("closing the window", () => {
  it("saves pages and the layout before it quits", async () => {
    setWorkspace({ id: "w1", name: "w1" } as Workspace);
    editPage(page("a"), { body: "Low water at noon." });
    saveSession();
    close();
    await waitFor(() => expect(quits()).toBe(1));
    const quit = commands.indexOf("app_quit");
    expect(commands.indexOf("note_update")).toBeGreaterThan(-1);
    expect(commands.indexOf("note_update")).toBeLessThan(quit);
    expect(commands.indexOf("session_save")).toBeGreaterThan(-1);
    expect(commands.indexOf("session_save")).toBeLessThan(quit);
  });

  it("asks as well when something else that was written could not be saved", async () => {
    const remove = onFlush(async () => {
      throw new Error("A draft could not be saved.");
    });
    close();
    expect(await screen.findByText(/Something you wrote could not be saved/)).toBeTruthy();
    expect(quits()).toBe(0);
    remove();
  });

  it("asks before a research that is under way ends with it", async () => {
    setHandoffs([{ id: "h", kind: "research", state: "working", detail: {} } as never]);
    close();
    await screen.findByText(/A research is still at work\./);
    expect(commands).toContain("app_stay");
    expect(quits()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Quit anyway" }));
    await waitFor(() => expect(quits()).toBe(1));
    setHandoffs([]);
  });

  it("asks before an answer that is being written or a paused download ends with it", async () => {
    const running = { id: "t", workspaceId: "w1", state: "running", helpersActive: 0 };
    setRail("threads", [running as unknown as ThreadSummary]);
    commands = [];
    const loadsAre = (list: unknown[]) => {
      vi.mocked(call).mockResolvedValueOnce(list as never);
      return refreshDownloads();
    };
    close();
    await screen.findByText(/An answer is still being written\./);
    expect(commands).toContain("app_stay");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    setRail("threads", [{ ...running, state: "waiting" } as unknown as ThreadSummary]);
    close();
    await screen.findByText(/A conversation waits for you\./);
    expect(screen.queryByText(/still being written/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    setRail("threads", []);
    await loadsAre([{ id: "d", state: "paused" }]);
    close();
    await screen.findByText(/A download is not finished\./);
    expect(quits()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await loadsAre([]);
  });

  it("asks first when a page could not be saved, and lets the person stay", async () => {
    diskFull = true;
    editPage(page("b"), { body: "The only copy." });
    close();
    await screen.findByRole("heading", { name: "Quit anyway?" });
    expect(screen.getByText(/Something you wrote could not be saved/)).toBeTruthy();
    // Without this the core would quit after four seconds, whatever is asked.
    expect(commands).toContain("app_stay");
    expect(quits()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Keep Nagi open" }));
    expect(screen.queryByRole("heading", { name: "Quit anyway?" })).toBeNull();
    expect(quits()).toBe(0);
  });

  it("quits with unsaved pages once the person says so", async () => {
    diskFull = true;
    editPage(page("c"), { body: "Not needed." });
    close();
    fireEvent.click(await screen.findByRole("button", { name: "Quit anyway" }));
    expect(quits()).toBe(1);
  });
});

describe("keeping a passage", () => {
  it("leads to the page it made when asked to show it", async () => {
    setWorkspace({ id: "w1", name: "w1" } as Workspace);
    setTabs(reconcile([{ id: "tab", workspaceId: "w1", url: "", title: "" } as Tab]));
    capture({ tabId: "tab", text: "Low water at noon.", source: {}, truncated: false });
    const show = await screen.findByRole("button", { name: "Show" });
    openPage("b", "another");
    fireEvent.click(show);
    expect(session.openNoteId).toBe("kept");
  });
});

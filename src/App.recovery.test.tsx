// @vitest-environment jsdom
/** Startup repair notices, and closing with more than one unsaved page. */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { editPage } from "./features/notebook/pages";
import { setWorkspace } from "./lib/app-state";
import type { Note, Workspace } from "./lib/contracts";
import { call, on } from "./lib/ipc";
import { dismissToast } from "./ui";

vi.mock("./lib/ipc", async (original) => ({
  ...(await original<typeof import("./lib/ipc")>()),
  call: vi.fn(),
  on: vi.fn(),
}));

configure({ asyncUtilTimeout: 5_000 });

let commands: string[] = [];
let diskFull = false;
let repaired: string | null = null;
let migratedNotice: string | null = null;
let close: () => void = () => {};
const quits = () => commands.filter((c) => c === "app_quit").length;

const page = (id: string) =>
  ({
    id,
    workspaceId: "w1",
    notebookId: "b",
    title: id,
    body: "",
    sources: [],
    position: 0,
    createdAt: 1,
    updatedAt: 1,
  }) as unknown as Note;

beforeEach(async () => {
  commands = [];
  diskFull = false;
  repaired = null;
  migratedNotice = null;
  vi.mocked(call).mockImplementation((async (command: string) => {
    commands.push(command);
    if (command === "note_update" && diskFull) throw new Error("The disk is full.");
    if (command === "note_update") return { id: "", updatedAt: 2 };
    if (command === "settings_load") {
      return { theme: "light", greeting: "plain", shortcuts: [], pinnedSites: [], searchUrl: "" };
    }
    if (command === "storage_recovery") return repaired;
    if (command === "migration_notice") return migratedNotice;
    return command.endsWith("_list") ? [] : null;
  }) as typeof call);
  vi.mocked(on).mockImplementation((async (event: string, run: (payload?: unknown) => void) => {
    if (event === "app:closing") close = run;
    return () => {};
  }) as typeof on);
  vi.stubGlobal("requestIdleCallback", () => 0);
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
});
afterEach(() => {
  cleanup();
  dismissToast();
  setWorkspace(null);
  vi.unstubAllGlobals();
});

async function start() {
  render(() => <App panes={{}} />);
  await waitFor(() => expect(commands).toContain("app_ready"));
}

describe("saved data that had to be repaired", () => {
  it("shows the recovery message once the window is ready", async () => {
    repaired = "Nagi set a damaged notebook aside and started with a new one.";
    await start();
    expect(
      await screen.findByText("Nagi set a damaged notebook aside and started with a new one."),
    ).toBeTruthy();
  });

  it("shows a plain notice when some browsing data could not be carried over", async () => {
    migratedNotice =
      "Some sign-ins couldn't be carried over after the update, so you may need to sign in to those sites again. Your old profile was left untouched.";
    await start();
    expect(await screen.findByText(migratedNotice)).toBeTruthy();
  });

  it("says nothing when storage did not need repair", async () => {
    await start();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("closing with unsaved pages", () => {
  it("names how many pages could not be saved, and stays open until asked", async () => {
    await start();
    setWorkspace({ id: "w1", name: "w1" } as Workspace);
    diskFull = true;
    editPage(page("a"), { body: "First copy." });
    editPage(page("b"), { body: "Second copy." });
    close();
    await screen.findByRole("heading", { name: "Quit anyway?" });
    expect(screen.getByText(/2 things you wrote could not be saved/)).toBeTruthy();
    expect(commands).toContain("app_stay");
    expect(quits()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Keep Nagi open" }));
    expect(screen.queryByRole("heading", { name: "Quit anyway?" })).toBeNull();
    expect(quits()).toBe(0);
  });
});

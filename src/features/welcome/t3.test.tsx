// @vitest-environment jsdom
/** Choosing threads from T3 Code, and what is said when they are here. */
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaces } from "../../lib/app-state";
import type { T3Project } from "../../lib/commands/system";
import { sayThreads } from "./model";
import { T3Dialog } from "./T3Dialog";

const thread = (id: string, brought = false) => ({
  ...{ id, title: `About ${id}`, updatedAt: 0, messages: 2, brought },
});
let projects: T3Project[] = [];
let took: unknown[] = [];
let odd: "look" | "take" | null = null;
const TIDE = { id: "w", name: "Tide", path: "C:\\tide", trusted: false };

beforeEach(() => {
  projects = [
    {
      ...{ id: "p", name: "Tide", folder: "C:\\tide", here: true },
      threads: [thread("one"), thread("two"), thread("had", true)],
    },
    { id: "g", name: "Gone", folder: "D:\\gone", here: false, threads: [thread("lost")] },
  ];
  took = [];
  odd = null;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
  };
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as never;
  mockIPC(
    (command, args) => {
      if (command === "bring_t3_look") {
        if (odd === "look") throw { code: "unavailable", message: "Nagi does not know this yet." };
        return projects;
      }
      if (command === "bring_t3_take") {
        if (odd === "take") throw { code: "unavailable", message: "Close T3 Code and try again." };
        const { threads } = args as { threads: string[] };
        took.push(threads);
        projects = projects.map((p) => ({
          ...p,
          threads: p.threads.map((t) => ({ ...t, brought: t.brought || threads.includes(t.id) })),
        }));
        return { threads: threads.length, settled: 0, known: 0, missed: 0, shortened: 0 };
      }
      if (command === "workspace_list") return [TIDE];
      if (command === "agent_rail") return { threads: [], looks: [] };
      return [];
    },
    { shouldMockEvents: true },
  );
});
afterEach(() => {
  cleanup();
  clearMocks();
  vi.restoreAllMocks();
});

const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const open = () => render(() => <T3Dialog open onClose={() => {}} />);

describe("threads from T3 Code", () => {
  it("brings the chosen ones, and leaves those that are here or have no folder", async () => {
    open();
    await screen.findByText("About one");
    expect(button("Bring 2 threads over").disabled).toBe(false);
    expect(screen.queryByRole("checkbox", { name: /About had/ })).toBeNull();
    expect(screen.getByText("In Nagi already")).toBeTruthy();
    expect(box(/About lost/).disabled).toBe(true);
    fireEvent.click(box(/About two/));
    expect(box(/Everything in Tide/).indeterminate).toBe(true);
    fireEvent.click(button("Bring 1 thread over"));
    await screen.findByText(/1 thread is in Nagi now/);
    expect(took).toEqual([["one"]]);
    expect(screen.getAllByText("In Nagi already")).toHaveLength(2);
    await waitFor(() => expect(workspaces().map((w) => w.name)).toEqual(["Tide"]));
    // Another one can follow.
    button("Done");
    fireEvent.click(box(/About two/));
    fireEvent.click(button("Bring 1 thread over"));
    await waitFor(() => expect(took).toEqual([["one"], ["two"]]));
  });

  it("chooses a whole project, all or none", async () => {
    open();
    await screen.findByText("About one");
    fireEvent.click(button("Choose none"));
    expect(button("Bring over").disabled).toBe(true);
    fireEvent.click(box(/Everything in Tide/));
    expect(box(/About one/).checked && box(/About two/).checked).toBe(true);
    fireEvent.click(box(/Everything in Tide/));
    fireEvent.click(button("Choose all"));
    button("Bring 2 threads over");
  });

  it("says why nothing came", async () => {
    odd = "look";
    open();
    await screen.findByText("Nagi does not know this yet.");
    button("Done");
    cleanup();
    odd = "take";
    open();
    await screen.findByText("About one");
    fireEvent.click(button("Bring 2 threads over"));
    await screen.findByText("Close T3 Code and try again.");
    expect(button("Bring 2 threads over").disabled).toBe(false);
  });

  it("says what came, and what did not", () => {
    const none = { threads: 0, settled: 0, known: 0, missed: 0, shortened: 0 };
    expect(sayThreads({ ...none, threads: 1, settled: 1, shortened: 1 })).toBe(
      "1 thread is in Nagi now. Find it in Build, under its project. It is under Settled, as in T3 Code. It was very long, so only its newest part came.",
    );
    expect(sayThreads({ ...none, threads: 9, settled: 3, missed: 1 })).toBe(
      "9 threads are in Nagi now. Find them in Build, under their projects. 3 of them are under Settled, as in T3 Code. 1 thread could not be found any more.",
    );
    expect(sayThreads({ ...none, missed: 2 })).toBe(
      "Nothing came over. 2 threads could not be found any more.",
    );
  });
});

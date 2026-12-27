// @vitest-environment jsdom
/** The notebook from Ctrl+K: its pages by title, today's page and a new one. */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "../../lib/contracts";
import { notebook, page } from "../notebook/test-backend";
import { core, fillWindow, harbour, layOut, lights } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
// The window loads these after the first screen. Here they are ready from the start.
await Promise.all([
  import("../conversation/Conversation"),
  import("../notebook/Notebook"),
  import("../notebook/editor/PageEditor"),
]);
const { setExtraWindows } = await import("../../lib/windows");
const { closeWorkspace, openWorkspace, session, setSession } = await import("../../lib/app-state");

// The whole window is drawn here, which takes a while on a busy computer.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const labels = () =>
  [...document.querySelectorAll(".ui-palette-row")].map(
    (row) => row.querySelector(".ui-palette-label")?.textContent,
  );
const notebookShown = () => screen.queryByRole("region", { name: "Notebook" });
const title = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Page title" });

async function open(project: Workspace = harbour, layout: "browse" | "build" = "browse") {
  await openWorkspace(project);
  await screen.findByRole("button", { name: "More" });
  setSession("layout", layout);
}
async function look(words: string) {
  fireEvent.keyDown(document.body, { key: "k", code: "KeyK", ctrlKey: true });
  const field = await screen.findByRole("combobox", { name: /^Search commands/ });
  fireEvent.input(field, { target: { value: words } });
  return field;
}

beforeEach(async () => {
  core.reset();
  layOut(() => 0);
  core.books = [notebook("b1", harbour.id, "Tides"), notebook("b2", lights.id, "Lamps")];
  core.notes = [
    page("p1", "one", { workspaceId: harbour.id, title: "Harbour depths" }),
    page("p2", "two", { workspaceId: harbour.id, title: "Template for a harbour" }),
    page("p3", "three", { workspaceId: lights.id, notebookId: "b2", title: "Harbour lights" }),
    page("p4", "four", { workspaceId: harbour.id, title: "New page of the log" }),
  ];
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
});
afterEach(async () => {
  cleanup();
  await closeWorkspace();
});

describe("pages of the notebook in the palette", () => {
  it("are found before the notebook was opened, and open beside the page", async () => {
    await open();
    expect(notebookShown()).toBeNull();
    const field = await look("harbour depths");
    const option = await screen.findByRole("option", { name: /Harbour depths/ });
    expect(option.textContent).toContain("Tides");
    fireEvent.keyDown(field, { key: "Enter" });
    expect((await title()).value).toBe("Harbour depths");
    expect(notebookShown()).toBeTruthy();
    expect(session.layout).toBe("browse");
  });

  it("are only those of the open project, without its templates", async () => {
    await open();
    await look("harbour");
    await screen.findByRole("option", { name: /Harbour depths/ });
    expect(labels().join()).not.toMatch(/Harbour lights|Template/);
    fireEvent(screen.getByRole("dialog", { name: "Commands" }), new Event("cancel"));
    await open(lights);
    await look("harbour");
    await screen.findByRole("option", { name: /Harbour lights/ });
    expect(labels().join()).not.toMatch(/Harbour depths/);
  });

  it("open in Research when the person is in Build, which has no notebook beside it", async () => {
    await open(harbour, "build");
    const field = await look("harbour depths");
    await screen.findByRole("option", { name: /Harbour depths/ });
    fireEvent.keyDown(field, { key: "Enter" });
    expect((await title()).value).toBe("Harbour depths");
    expect(session.layout).toBe("research");
  });
});

describe("making a page from the palette", () => {
  it("comes before a page with that name, and the title has the keyboard", async () => {
    await open();
    const field = await look("new page");
    await screen.findByRole("option", { name: /New page of the log/ });
    expect(labels()[0]).toBe("New page");
    fireEvent.keyDown(field, { key: "Enter" });
    const made = await title();
    await waitFor(() => expect(made.value).toBe(""));
    await waitFor(() => expect(document.activeElement).toBe(made));
    expect(core.named("note_create")).toHaveLength(1);
  });

  it("opens the page of today", async () => {
    await open();
    const field = await look("today");
    expect(labels()[0]).toBe("Today's page");
    fireEvent.keyDown(field, { key: "Enter" });
    const { value } = await title();
    expect(value).toContain(String(new Date().getFullYear()));
    expect(session.openNoteId).toBe("today");
  });
});

describe("with Research in a window of its own", () => {
  afterEach(() => setExtraWindows([]));

  it("has that window make pages and open them", async () => {
    await open();
    setSession({ openNotebookId: "old", openNoteId: "older" });
    setExtraWindows([{ label: "win-1", mode: "research" }]);
    const choose = async (words: string, label: string) => {
      const field = await look(words);
      await waitFor(() => expect(labels()[0]).toBe(label));
      fireEvent.keyDown(field, { key: "Enter" });
    };
    await choose("new page", "New page");
    await choose("today", "Today's page");
    await choose("harbour dep", "Harbour depths");
    await choose("show notebook", "Show notebook");
    const workspaceId = harbour.id;
    expect(core.named("window_hand")).toMatchObject([
      { mode: "research", task: { kind: "new-page", workspaceId } },
      { task: { kind: "today", workspaceId } },
      { task: { kind: "notebook", notebookId: "b1", noteId: "p1", workspaceId } },
      // What is open there is not known here.
      { task: { kind: "notebook", notebookId: null, noteId: null } },
    ]);
    expect(core.named("note_create")).toHaveLength(0);
    expect(session.openNoteId).toBe("older");
  });
});

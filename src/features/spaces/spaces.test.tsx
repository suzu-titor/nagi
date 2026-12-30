// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspace, setWorkspaces, workspaces } from "../../lib/app-state";
import type { Space, SpaceProject } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { MenuHost, ToastHost } from "../../ui";
import { archiveProject, SpaceDialogs, SpaceTiles } from ".";

const pick = vi.fn<() => Promise<string | null>>();
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: () => pick() }));

import { daysLeft } from "./Arrange";
import {
  allSpaces,
  archivedIn,
  foldProject,
  homeOf,
  isInternet,
  lastIn,
  loadSpaces,
  lookOf,
  orderModes,
  orderProjects,
  projectsOf,
  setArranging,
  setSpaces,
  spaceOf,
  spaces,
  takeIn,
} from "./state";

const place = (id: string, path: string | null, lastOpenedAt = 0): Workspace => ({
  ...{ id, name: id, path, trusted: false, createdAt: 0, lastOpenedAt },
});
const project = (id: string, more: Partial<SpaceProject> = {}): SpaceProject => ({
  ...{ id, icon: "folder", tint: "moss", folded: true, archivedAt: null, ...more },
});
const space = (id: string, homeId: string | null, projects: SpaceProject[] = []): Space => ({
  ...{ id, name: id, icon: "book", tint: "lamp", homeId, lastId: null, projects },
  ...{ archivedAt: null, removedAt: null },
});
const net = place("net", null);
const desk = place("desk", null);
const bench = place("bench", null);
const thesis = place("thesis", "C:/thesis", 1);
const shop = place("shop", "C:/shop", 2);

let asked: [string, unknown][] = [];
let stored: Space[] = [];
let refuses: string[] = [];
/** Holds back the next answer with the modes. */
let late: Promise<void> | null = null;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  asked = [];
  refuses = [];
  pick.mockReset();
  stored = [
    space("internet", "net"),
    space("study", "desk", [project("thesis")]),
    space("work", null),
  ];
  setSpaces(stored);
  setWorkspaces([net, desk, thesis, shop]);
  setWorkspace(null);
  mockIPC((command, args) => {
    asked.push([command, args]);
    if (command === "space_list") {
      const [old, wait] = [stored, late];
      late = null;
      return wait ? wait.then(() => old) : stored;
    }
    if (command === "workspace_list") return workspaces();
    if (refuses.includes(command)) throw { code: "internal", message: "No." };
    if (command === "space_open") {
      const id = (args as { id: string }).id;
      return id === "internet" ? net : id === "new" ? place("band-home", null) : bench;
    }
    if (command === "space_save") {
      const given = args as { id: string | null; name: string; icon: string; tint: string };
      if (!given.name) throw { code: "invalid", message: "Give it a name." };
      if (!given.id) {
        stored = [
          ...stored,
          { ...space("new", null), name: given.name, icon: given.icon, tint: given.tint },
        ];
      }
      return "new";
    }
    if (command === "project_new") {
      const { name } = args as { name: string };
      const created = { ...place("made-1", `C:/Nagi/${name}`), name, trusted: true };
      setWorkspaces([...workspaces(), created]);
      return created;
    }
    if (command === "workspace_open_folder") {
      const { path } = args as { path: string };
      const opened = { ...place("picked-1", path), name: "Picked" };
      setWorkspaces([...workspaces(), opened]);
      return opened;
    }
    if (command === "space_archive") {
      const { id } = args as { id: string };
      stored = stored.map((s) => (s.id === id ? { ...s, archivedAt: Date.now() } : s));
      return null;
    }
    if (command === "space_restore") {
      const { id } = args as { id: string };
      stored = stored.map((s) => (s.id === id ? { ...s, archivedAt: null, removedAt: null } : s));
      return null;
    }
    if (command === "space_project_archive") {
      const { id, archived } = args as { id: string; archived: boolean };
      stored = stored.map((s) => ({
        ...s,
        projects: s.projects.map((p) =>
          p.id === id ? { ...p, archivedAt: archived ? Date.now() : null } : p,
        ),
      }));
      return null;
    }
    return null;
  });
});
afterEach(() => {
  cleanup();
  clearMocks();
  setSpaces([]);
});
const calls = (name: string) => asked.filter(([c]) => c === name).map(([, args]) => args);

describe("where things are", () => {
  it("knows the mode of a home and of a project, and Work has the rest", () => {
    expect(spaceOf(net)?.id).toBe("internet");
    expect(spaceOf(desk)?.id).toBe("study");
    expect(spaceOf(thesis)?.id).toBe("study");
    expect(spaceOf(shop)?.id).toBe("work");
    expect(projectsOf(stored[2] as Space).map((p) => p.id)).toEqual(["shop"]);
  });

  it("only the internet lets conversations go", () => {
    expect(isInternet(net)).toBe(true);
    expect(isInternet(desk)).toBe(false);
    expect(isInternet(shop)).toBe(false);
    expect(isInternet(null)).toBe(false);
  });

  it("puts a new project into the mode it was added from, and leaves a known one", async () => {
    setWorkspace(desk);
    await takeIn(shop, [net, desk, thesis]);
    expect(calls("space_put")).toEqual([{ id: "study", projectId: "shop" }]);
    await takeIn(shop, [shop]);
    expect(calls("space_put")).toHaveLength(1);
    await takeIn(shop, [shop], { id: "study" });
    expect(calls("space_put")).toHaveLength(2);
    setWorkspace(net);
    await takeIn(place("other", "C:/o"), []);
    expect(calls("space_put")).toHaveLength(2);
  });

  it("lists a home that was made just now", async () => {
    await homeOf({ id: "work" });
    expect(calls("space_list")).toHaveLength(1);
  });
});

describe("the order and the look of things", () => {
  const two = () => [project("shop"), project("thesis")];

  it("follows the list, with what is new at the end and the archive apart", () => {
    setSpaces([space("work", null, [project("thesis"), project("gone", { archivedAt: 5 })])]);
    setWorkspaces([shop, place("gone", "C:/g"), thesis]);
    const [work] = spaces() as [Space];
    expect(projectsOf(work).map((p) => p.id)).toEqual(["thesis", "shop"]);
    expect(archivedIn(work).map((p) => p.id)).toEqual(["gone"]);
    expect(lookOf("shop").tint).toBe("slate");
  });

  it("changes at once, and back again if the core refuses", async () => {
    setSpaces([space("work", null, two())]);
    const ids = () => projectsOf(spaces()[0] as Space).map((p) => p.id);
    const done = orderProjects(["thesis", "shop"]);
    expect(ids()).toEqual(["thesis", "shop"]);
    await done;
    refuses = ["space_project_fold", "space_project_order"];
    await expect(orderProjects(["shop", "thesis"])).rejects.toBeTruthy();
    expect(ids()).toEqual(["thesis", "shop"]);
    await expect(foldProject("shop", false)).rejects.toBeTruthy();
    expect(lookOf("shop").folded).toBe(true);
  });

  it("keeps the change that worked when an earlier one is refused after it", async () => {
    stored = [space("work", null, two())];
    setSpaces(stored);
    refuses = ["space_project_fold"];
    const folding = foldProject("shop", false);
    refuses = ["nothing"];
    stored = [space("work", null, [project("thesis"), project("shop")])];
    const moving = orderProjects(["thesis", "shop"]);
    refuses = ["space_project_fold"];
    await expect(folding).rejects.toBeTruthy();
    await moving;
    expect(projectsOf(spaces()[0] as Space).map((p) => p.id)).toEqual(["thesis", "shop"]);
    expect(lookOf("shop").folded).toBe(true);
  });

  it("keeps a change that is made while the modes are still being loaded", async () => {
    stored = [space("work", null, two())];
    setSpaces(stored);
    let answer = () => {};
    late = new Promise((done) => {
      answer = done;
    });
    const loading = loadSpaces();
    await waitFor(() => expect(late).toBeNull());
    await foldProject("shop", false);
    stored = structuredClone(allSpaces());
    answer();
    await loading;
    expect(lookOf("shop").folded).toBe(false);
  });

  it("leaves a hidden mode in its place when the others are ordered", async () => {
    const hidden = { ...space("old", null), archivedAt: 1 };
    setSpaces([space("internet", "net"), hidden, space("study", "desk"), space("work", null)]);
    await orderModes(["work", "study", "internet"]);
    expect(allSpaces().map((s) => s.id)).toEqual(["work", "old", "study", "internet"]);
  });

  it("goes back to what was open last in a mode, or to its home", async () => {
    setSpaces([space("internet", "net"), { ...space("work", "bench"), lastId: "shop" }]);
    expect((await lastIn(spaces()[1] as Space)).id).toBe("shop");
    setWorkspaces([net, bench]);
    expect((await lastIn(spaces()[1] as Space)).id).toBe("bench");
  });

  it("counts the days until a removed mode is gone", () => {
    const day = 24 * 60 * 60 * 1000;
    expect(daysLeft(1000, 1000)).toBe("Deleted in 30 days");
    expect(daysLeft(0, 29.5 * day)).toBe("Deleted in 1 day");
    expect(daysLeft(0, 40 * day)).toBe("Deleted soon");
  });
});

describe("on the start screen", () => {
  const show = () => {
    const onOpen = vi.fn();
    const actions = { openWorkspace: vi.fn(async () => {}) };
    render(() => (
      <>
        <SpaceTiles busy={false} onOpen={onOpen} actions={actions} />
        <SpaceDialogs actions={actions} />
        <MenuHost />
        <ToastHost />
      </>
    ));
    return { onOpen, actions };
  };
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const choose = (name: string) => fireEvent.click(screen.getByRole("menuitem", { name }));

  it("opens with one press and says what is inside", () => {
    const { onOpen } = show();
    const study = screen.getByRole("button", { name: "study" });
    expect(study.textContent).toContain("1 project");
    fireEvent.click(study);
    expect(onOpen).toHaveBeenCalledWith(spaces()[1]);
  });

  it("makes one, enters it at once, and says what is missing and whose sign-ins it uses", async () => {
    const { actions } = show();
    press("New mode");
    const about = screen.getByRole("dialog").textContent;
    expect(about).toContain("You stay signed in to the same sites in every mode");
    expect(about).toContain("for separate accounts add another user");
    press("Make mode");
    expect((await screen.findByRole("alert")).textContent).toBe("Give it a name.");
    fireEvent.input(screen.getByLabelText("Name"), { target: { value: "Band" } });
    fireEvent.click(screen.getByLabelText("Sound"));
    fireEvent.click(screen.getByLabelText("Clay"));
    press("Make mode");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("space_save").at(-1)).toEqual({
      ...{ id: null, name: "Band", icon: "sound", tint: "clay" },
    });
    expect(actions.openWorkspace).toHaveBeenCalledWith(place("band-home", null));
  });

  it("adds a new project by name into that mode, or lets you choose a folder", async () => {
    const { actions } = show();
    press("More for study");
    choose("Add a project…");
    const dialog = screen.getByRole("dialog", { name: "New project" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Give the project a name.");
    fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "Tide tables" } });
    fireEvent.submit(within(dialog).getByLabelText("Name").closest("form") as HTMLFormElement);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("project_new")).toEqual([{ name: "Tide tables" }]);
    expect(calls("space_put")).toEqual([{ id: "study", projectId: "made-1" }]);
    expect(actions.openWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: "made-1", name: "Tide tables", trusted: true }),
    );

    pick.mockResolvedValueOnce("C:/existing");
    press("More for study");
    choose("Add a project…");
    fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("workspace_open_folder")).toEqual([{ path: "C:/existing" }]);
    expect(actions.openWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "picked-1", path: "C:/existing" }),
    );
  });

  it("dismisses an archive toast when the mode or project is brought back another way", async () => {
    const { actions } = show();
    press("More for study");
    choose("Archive mode");
    await screen.findByText("Archived study");
    setArranging(true);
    fireEvent.click(
      within(screen.getByRole("list", { name: "Archived modes" })).getByRole("button", {
        name: "Bring back",
      }),
    );
    await waitFor(() => expect(screen.queryByText("Archived study")).toBeNull());
    setArranging(false);

    await archiveProject(thesis, actions);
    await screen.findByText("Archived thesis");
    press("More for study");
    choose("Archived projects");
    choose("thesis");
    await waitFor(() => expect(screen.queryByText("Archived thesis")).toBeNull());
  });

  it("puts a mode away and leaves it first when it is open, with one press to undo", async () => {
    const { actions } = show();
    setWorkspace(desk);
    press("More for study");
    choose("Remove mode");
    await screen.findByText("Removed study. Its project is in work.");
    expect(actions.openWorkspace).toHaveBeenCalledWith(net);
    expect(calls("space_remove")).toEqual([{ id: "study" }]);
    press("Undo");
    await waitFor(() => expect(calls("space_restore")).toEqual([{ id: "study" }]));
    press("More for study");
    choose("Archive mode");
    await waitFor(() => expect(calls("space_archive")).toEqual([{ id: "study" }]));
  });

  it("Internet and Work cannot be put away", () => {
    show();
    for (const name of ["internet", "work"]) {
      press(`More for ${name}`);
      expect(screen.queryByRole("menuitem", { name: "Remove mode" })).toBeNull();
      expect(screen.queryByRole("menuitem", { name: "Archive mode" })).toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    }
  });

  it("lists every mode for its order, and what was put away to bring back", async () => {
    stored = [
      ...stored,
      { ...space("band", null), archivedAt: 1 },
      { ...space("trip", null), removedAt: Date.now() },
    ];
    setSpaces(stored);
    show();
    setArranging(true);
    press("Move down internet");
    await waitFor(() =>
      expect(calls("space_order")).toEqual([{ ids: ["study", "internet", "work"] }]),
    );
    expect(screen.getByRole("list", { name: "Archived modes" }).textContent).toContain("band");
    const removed = within(screen.getByRole("list", { name: "Removed modes" }));
    expect(removed.getByText("Deleted in 30 days")).toBeTruthy();
    // Nothing is deleted without being asked once more.
    fireEvent.click(removed.getByRole("button", { name: "Delete trip now" }));
    expect(calls("space_erase")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Delete mode" }));
    await waitFor(() => expect(calls("space_erase")).toEqual([{ id: "trip" }]));
    setArranging(false);
  });
});

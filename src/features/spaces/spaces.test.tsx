// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspace, setWorkspaces, workspaces } from "../../lib/app-state";
import type { Space } from "../../lib/commands/spaces";
import type { Workspace } from "../../lib/contracts";
import { MenuHost, ToastHost } from "../../ui";
import { SpaceDialogs, SpaceTiles } from ".";
import { homeOf, isInternet, projectsOf, setSpaces, spaceOf, spaces, takeIn } from "./state";

const place = (id: string, path: string | null, lastOpenedAt = 0): Workspace => ({
  ...{ id, name: id, path, trusted: false, createdAt: 0, lastOpenedAt },
});
const space = (id: string, homeId: string | null, projectIds: string[] = []): Space => ({
  ...{ id, name: id, icon: "book", tint: "lamp", homeId, projectIds },
});
const net = place("net", null);
const desk = place("desk", null);
const thesis = place("thesis", "C:/thesis", 1);
const shop = place("shop", "C:/shop", 2);

let asked: [string, unknown][] = [];
let stored: Space[] = [];
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  asked = [];
  stored = [space("internet", "net"), space("study", "desk", ["thesis"]), space("work", null)];
  setSpaces(stored);
  setWorkspaces([net, desk, thesis, shop]);
  setWorkspace(null);
  mockIPC((command, args) => {
    asked.push([command, args]);
    if (command === "space_list") return stored;
    if (command === "workspace_list") return workspaces();
    if (command === "space_open") return place("made", null);
    if (command === "space_save") {
      if (!(args as { name: string }).name) throw { code: "invalid", message: "Give it a name." };
      return "new";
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
  it("knows the space of a home and of a project, and Work has the rest", () => {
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

  it("puts a new project into the space it was added from, and leaves a known one", async () => {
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

describe("on the start screen", () => {
  const show = () => {
    const [onOpen, onLeave] = [vi.fn(), vi.fn(async () => {})];
    render(() => (
      <>
        <SpaceTiles busy={false} onOpen={onOpen} onProject={() => {}} />
        <SpaceDialogs onLeave={onLeave} />
        <MenuHost />
        <ToastHost />
      </>
    ));
    return { onOpen, onLeave };
  };

  it("opens with one press and says what is inside", () => {
    const { onOpen } = show();
    const study = screen.getByRole("button", { name: "study" });
    expect(study.textContent).toContain("1 project");
    fireEvent.click(study);
    expect(onOpen).toHaveBeenCalledWith(spaces()[1]);
  });

  it("makes one, and says what is missing", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "New space" }));
    fireEvent.click(screen.getByRole("button", { name: "Make space" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Give it a name.");
    fireEvent.input(screen.getByLabelText("Name"), { target: { value: "Band" } });
    fireEvent.click(screen.getByLabelText("Sound"));
    fireEvent.click(screen.getByLabelText("Clay"));
    fireEvent.click(screen.getByRole("button", { name: "Make space" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("space_save").at(-1)).toEqual({
      ...{ id: null, name: "Band", icon: "sound", tint: "clay" },
    });
  });

  it("says what goes before a space is removed, and leaves it first when it is open", async () => {
    const { onLeave } = show();
    setWorkspace(desk);
    fireEvent.click(screen.getByRole("button", { name: "More for study" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove space…" }));
    const said = (await screen.findByRole("dialog")).textContent;
    expect(said).toContain("Its own tabs, notes and conversations are deleted.");
    expect(said).toContain("Its project moves to work");
    expect(calls("space_remove")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove space" }));
    await waitFor(() => expect(calls("space_remove")).toEqual([{ id: "study" }]));
    expect(onLeave).toHaveBeenCalledOnce();
  });

  it("Internet and Work cannot be removed", () => {
    show();
    for (const name of ["internet", "work"]) {
      fireEvent.click(screen.getByRole("button", { name: `More for ${name}` }));
      expect(screen.queryByRole("menuitem", { name: "Remove space…" })).toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    }
  });
});

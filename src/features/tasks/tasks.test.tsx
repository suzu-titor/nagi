// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspace, setWorkspaces } from "../../lib/app-state";
import type { ScheduledTask, TaskPlan } from "../../lib/commands/tasks";
import type { Workspace } from "../../lib/contracts";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let list: ScheduledTask[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "task_list") return structuredClone(list);
    if (command === "agent_providers") return [];
    return null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { setEditing, write } from "./state";
import { TaskDialog } from "./TaskDialog";
import { TaskSettings } from "./TaskSettings";
import { dayAndTime, nextOf, said, unitOf } from "./when";

const project = { id: "p", name: "Tide tables", path: "C:\\tides", trusted: true } as Workspace;
const task = (patch: Partial<ScheduledTask>): ScheduledTask => ({
  ...{ id: "t", workspaceId: "p", title: "Look around", text: "Look around, please." },
  ...{ provider: "claude", model: null, effort: null, fast: false, permission: null },
  ...{ place: null, sameThread: false, paused: false, nextAt: Date.now() + 9e6 },
  when: { kind: "every", minutes: 360 },
  ...{ missedAt: null, waitsUntil: null, last: null },
  ...patch,
});
const sent = (command: string) => calls.filter((c) => c.command === command);

beforeEach(() => {
  calls.length = 0;
  list = [];
  setWorkspaces([project]);
  setWorkspace(project);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  setEditing(null);
  cleanup();
});

describe("the words for a time", () => {
  const monday = new Date(2027, 2, 1, 9, 0).getTime();
  it("says how often as a person would", () => {
    const days = (d: number[]) => said({ kind: "days", time: "09:30", days: d });
    expect(days([0, 1, 2, 3, 4, 5, 6])).toMatch(/^Daily at 0?9:30/);
    expect(days([5, 4, 3, 2, 1])).toMatch(/^Weekdays at/);
    expect(days([4, 1])).toMatch(/^Monday and Thursday at/);
    expect(said({ kind: "every", minutes: 60 })).toBe("Every hour");
    expect(said({ kind: "every", minutes: 90 })).toBe("Every 90 minutes");
    expect(said({ kind: "every", minutes: 2880 })).toBe("Every 2 days");
    expect(unitOf(1440).one).toBe("day");
  });
  it("names the day while it is near", () => {
    expect(dayAndTime(monday + 36e5, monday)).toMatch(/^today at/);
    expect(dayAndTime(monday + 864e5, monday)).toMatch(/^tomorrow at/);
    expect(dayAndTime(monday + 3 * 864e5, monday)).toMatch(/^on Thursday at/);
    expect(dayAndTime(monday + 30 * 864e5, monday)).toMatch(/31/);
  });
  it("finds the next time", () => {
    const when = { kind: "days", time: "09:00", days: [1] } as const;
    expect(nextOf({ ...when, days: [1] }, monday - 1)).toBe(monday);
    expect(new Date(nextOf({ ...when, days: [1] }, monday) ?? 0).getDate()).toBe(8);
    expect(nextOf({ ...when, days: [] }, monday)).toBeNull();
    expect(nextOf({ kind: "once", at: monday }, monday)).toBeNull();
  });
});

describe("the page", () => {
  it("starts from an example when there is nothing yet", async () => {
    render(() => (
      <>
        <TaskSettings />
        <TaskDialog />
      </>
    ));
    fireEvent.click(await screen.findByRole("button", { name: /Run the tests/ }));
    const dialog = await screen.findByRole("dialog", { name: "New scheduled task" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent("task_save")).toHaveLength(1));
    const plan = sent("task_save")[0]?.args.plan as TaskPlan;
    expect(plan).toMatchObject({ workspaceId: "p", when: { kind: "every", minutes: 360 } });
    // Nothing was chosen, so it follows the settings as a build by hand does.
    expect(plan).toMatchObject({ permission: null, place: null, sameThread: false });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("offers a missed time with both ways out, and says why one failed", async () => {
    list = [
      task({
        missedAt: Date.now() - 864e5,
        last: { at: Date.now() - 9e8, state: "failed", message: "No base.", threadId: null },
      }),
    ];
    render(() => <TaskSettings />);
    expect(await screen.findByText(/It was due yesterday/)).toBeTruthy();
    expect(screen.getByText("No base.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(sent("task_skip")[0]?.args).toEqual({ id: "t" }));
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(sent("task_run")[0]?.args).toEqual({ id: "t" }));
    fireEvent.click(screen.getByRole("switch", { name: "Look around is on" }));
    await waitFor(() => expect(sent("task_pause")[0]?.args).toEqual({ id: "t", paused: true }));
  });
});

describe("writing one", () => {
  const create = () => screen.getByRole("button", { name: "Create task" }) as HTMLButtonElement;
  it("needs words, a day and a project that may run", async () => {
    render(() => <TaskDialog />);
    write({ text: "From the message box" });
    await screen.findByRole("dialog");
    expect(create().disabled).toBe(false);
    for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]) {
      fireEvent.click(screen.getByRole("button", { name: day }));
    }
    expect(create().disabled).toBe(true);
    expect(screen.getByText("Choose at least one day.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sunday" }));
    expect(create().disabled).toBe(false);
    setWorkspaces([{ ...project, trusted: false }]);
    expect(create().disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Trust it…" })).toBeTruthy();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewTabId, session, setWorkspace } from "../../lib/app-state";
import type { Workspace } from "../../lib/contracts";
import { call } from "../../lib/ipc";
import {
  command,
  endPreview,
  error,
  leaveProposal,
  previewFrom,
  previewRun,
  reloadPreview,
  setCommand,
  startPreview,
  status,
  stopPreview,
} from "./preview-state";

vi.mock("../../lib/ipc", () => ({ call: vi.fn() }));

type Args = Record<string, unknown>;

/** A core that answers when the test says so. */
const core = {
  calls: [] as [string, Args][],
  /** Preview starts waiting for an address, oldest first. */
  starting: [] as { args: Args; ready: (url: string) => void; fail: (why: string) => void }[],
  refuseTab: false,
  made: 0,
};
const named = (name: string) => core.calls.filter(([n]) => n === name).map(([, args]) => args);
const order = () => core.calls.map(([name]) => name);
const settle = () => new Promise((done) => setTimeout(done, 0));

/** Answers the waiting start for this run, or the project's own. */
function ready(runId: string | null) {
  const at = core.starting.findIndex((s) => s.args.runId === runId);
  core.starting.splice(at, 1)[0]?.ready(`http://127.0.0.1/${runId ?? "project"}`);
  return settle();
}

const project = (id: string) => ({ id, name: id, path: `/${id}`, trusted: true }) as Workspace;

beforeEach(async () => {
  vi.mocked(call).mockImplementation((async (name: string, args: Args = {}) => {
    core.calls.push([name, args]);
    if (name === "preview_start") {
      return new Promise((resolve, reject) => {
        core.starting.push({
          args,
          ready: (url) => resolve(url),
          fail: (why) => reject(new Error(why)),
        });
      });
    }
    if (name === "tab_create") {
      if (core.refuseTab) throw new Error("No more tabs.");
      core.made += 1;
      return { id: `tab-${core.made}`, url: args.url };
    }
    return null;
  }) as typeof call);
  setWorkspace(project("w1"));
  await endPreview();
  core.calls = [];
  core.starting = [];
  core.refuseTab = false;
  core.made = 0;
});

describe("starting and stopping", () => {
  it("shows the project once its address is known", async () => {
    setCommand("  npm run dev ");
    void startPreview();
    expect(status()).toBe("starting");
    await settle();
    await ready(null);
    expect(named("preview_start")).toEqual([
      { workspaceId: "w1", command: "npm run dev", runId: null },
    ]);
    expect(status()).toBe("running");
    expect(previewTabId()).toBe("tab-1");
    expect(session.previewUrl).toBe("http://127.0.0.1/project");
  });

  it("serves the files when there is no command", async () => {
    void startPreview();
    await settle();
    expect(named("preview_start")[0]?.command).toBeNull();
  });

  it("ignores a second press while it starts, and does nothing without a project", async () => {
    void startPreview();
    void startPreview();
    await settle();
    expect(named("preview_start")).toHaveLength(1);
    await endPreview();
    core.calls = [];
    setWorkspace(null);
    await startPreview();
    expect(core.calls).toEqual([]);
  });

  it("says why it could not start", async () => {
    void startPreview();
    await settle();
    core.starting[0]?.fail("The preview command stopped.");
    await settle();
    expect(error()).toBe("The preview command stopped.");
    expect(status()).toBe("idle");
    expect(previewTabId()).toBeNull();
  });

  it("stops the server when its page could not be opened", async () => {
    core.refuseTab = true;
    void startPreview();
    await settle();
    await ready(null);
    expect(error()).toBe("No more tabs.");
    expect(named("preview_stop")).toEqual([{ workspaceId: "w1" }]);
  });

  it("closes the page and the server on Stop", async () => {
    void startPreview();
    await settle();
    await ready(null);
    await stopPreview();
    expect(named("tab_close")).toEqual([{ id: "tab-1" }]);
    expect(named("preview_stop")).toEqual([{ workspaceId: "w1" }]);
    expect(status()).toBe("idle");
    expect(previewTabId()).toBeNull();
  });

  it("opens nothing for an address that arrives after Stop", async () => {
    void startPreview();
    await settle();
    await stopPreview();
    await ready(null);
    expect(named("tab_create")).toEqual([]);
    expect(status()).toBe("idle");
  });

  it("says nothing about a failure of a preview that was stopped", async () => {
    void startPreview();
    await settle();
    await stopPreview();
    core.starting[0]?.fail("Too late.");
    await settle();
    expect(error()).toBeNull();
  });

  it("reloads the page it shows", async () => {
    reloadPreview();
    expect(core.calls).toEqual([]);
    void startPreview();
    await settle();
    await ready(null);
    reloadPreview();
    expect(named("browser_reload")).toEqual([{ id: "tab-1" }]);
  });
});

describe("proposed changes", () => {
  it("shows plain files straight away", async () => {
    void previewFrom("r1");
    await settle();
    await ready("r1");
    expect(named("preview_start")).toEqual([{ workspaceId: "w1", command: null, runId: "r1" }]);
    expect(previewRun()).toBe("r1");
    expect(status()).toBe("running");
  });

  it("does not run the command on proposed code until asked", async () => {
    setCommand("npm run dev");
    await previewFrom("r1");
    await settle();
    expect(named("preview_start")).toEqual([]);
    expect(previewRun()).toBe("r1");
    expect(status()).toBe("idle");
  });

  it("does not restart a preview that already shows them", async () => {
    void previewFrom("r1");
    await settle();
    await ready("r1");
    core.calls = [];
    await previewFrom("r1");
    expect(core.calls).toEqual([]);
  });

  it("goes back to a running project when asked to show the project instead", async () => {
    setCommand("npm run dev");
    void startPreview();
    await settle();
    await ready(null);
    await previewFrom("r1");
    void startPreview();
    await settle();
    await ready("r1");
    core.calls = [];
    void previewFrom(null);
    await settle();
    expect(named("preview_start")).toEqual([
      { workspaceId: "w1", command: "npm run dev", runId: null },
    ]);
  });

  it("comes back stopped when the changes are gone, and starts no command", async () => {
    setCommand("npm run dev");
    await previewFrom("r1");
    void startPreview();
    await settle();
    await ready("r1");
    core.calls = [];
    leaveProposal();
    await settle();
    expect(named("preview_start")).toEqual([]);
    expect(named("preview_stop")).toEqual([{ workspaceId: "w1" }]);
    expect(previewRun()).toBeNull();
    expect(status()).toBe("idle");
  });

  it("shows the run asked for last, however late the earlier one answers", async () => {
    void previewFrom("first");
    await settle();
    void previewFrom("second");
    await settle();
    await ready("second");
    await ready("first");
    expect(previewRun()).toBe("second");
    expect(named("tab_create").map((a) => a.url)).toEqual(["http://127.0.0.1/second"]);
    // The later preview replaced the earlier one natively. Stopping would end it.
    expect(order().lastIndexOf("preview_stop")).toBeLessThan(order().lastIndexOf("preview_start"));
    expect(status()).toBe("running");
  });

  it("starts the run it names when two are asked for at once", async () => {
    void previewFrom("first");
    void previewFrom("second");
    await settle();
    expect(named("preview_start").map((a) => a.runId)).toEqual(["second"]);
    expect(previewRun()).toBe("second");
  });

  it("ends the running preview before it starts the next one", async () => {
    void previewFrom("first");
    await settle();
    await ready("first");
    core.calls = [];
    void previewFrom("second");
    void previewFrom("third");
    await settle();
    expect(order().slice(0, 2)).toEqual(["tab_close", "preview_stop"]);
    expect(order().at(-1)).toBe("preview_start");
    expect(named("preview_start").map((a) => a.runId)).toEqual(["third"]);
  });

  it("is forgotten with the project", async () => {
    setCommand("npm run dev");
    await previewFrom("r1");
    await endPreview();
    expect(previewRun()).toBeNull();
    expect(command()).toBe("");
  });

  it("leaves no server behind when the project is closed while it starts", async () => {
    void startPreview();
    await settle();
    await endPreview();
    setWorkspace(project("w2"));
    await ready(null);
    expect(named("preview_stop").every((a) => a.workspaceId === "w1")).toBe(true);
    expect(named("preview_stop").length).toBeGreaterThan(0);
    expect(named("tab_create")).toEqual([]);
  });
});

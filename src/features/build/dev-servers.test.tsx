// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DevServer } from "../../lib/commands/servers";
import { ToastHost } from "../../ui";

const core = vi.hoisted(() => ({
  calls: [] as [string, unknown][],
  servers: [] as unknown[],
  refuses: false,
}));
vi.mock("../../lib/ipc", async (original) => {
  const real = await original<typeof import("../../lib/ipc")>();
  return {
    ...real,
    call: async (name: string, args: unknown) => {
      core.calls.push([name, args]);
      if (name === "servers_list") return structuredClone(core.servers);
      if (name === "servers_stop") {
        if (core.refuses) throw new real.AppError("forbidden", "Nagi did not start this one.");
        core.servers = core.servers.filter(
          (s) => (s as DevServer).port !== (args as { port: number }).port,
        );
      }
      return null;
    },
  };
});

const { addDevServer, clearDevServers, devServers } = await import("../shell/tools");
const { DevServers } = await import("./DevServers");

const server = (port: number, project: string, ours: boolean): DevServer => ({
  ...{ port, url: `http://localhost:${port}/`, workspaceId: project, project },
  ...{ program: "node", ours },
});
const show = (onOpenUrl = (_: string) => {}) =>
  render(() => (
    <>
      <DevServers workspaceId="w1" onOpenUrl={onOpenUrl} />
      <ToastHost />
    </>
  ));
const asked = () => core.calls.filter(([name]) => name === "servers_list").length;

beforeEach(() => {
  clearDevServers();
  Object.assign(core, { calls: [], refuses: false });
  core.servers = [server(5173, "Tides", true), server(8000, "Lantern", false)];
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("names the port and the project, and opens one", async () => {
  const onOpenUrl = vi.fn();
  show(onOpenUrl);
  fireEvent.click(await screen.findByRole("button", { name: "Open localhost:5173 of Tides" }));
  expect(onOpenUrl).toHaveBeenCalledWith("http://localhost:5173/");
  expect(screen.getByRole("button", { name: "Open localhost:8000 of Lantern" })).toBeTruthy();
  // Only what Nagi started can be stopped.
  expect(screen.queryByRole("button", { name: "Stop localhost:8000" })).toBeNull();
});

it("stops one with a press, and forgets what the terminal said about it", async () => {
  addDevServer("t1", "http://localhost:5173/");
  addDevServer("t1", "https://localhost:8443/");
  show();
  // It is there once, and the one that is not known by its port is there as well.
  await screen.findByRole("button", { name: "Open localhost:5173 of Tides" });
  expect(screen.getAllByText("localhost:5173")).toHaveLength(1);
  expect(screen.getByText("localhost:8443")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stop localhost:5173" }));
  await waitFor(() => expect(screen.queryByText("localhost:5173")).toBeNull());
  expect(core.calls).toContainEqual(["servers_stop", { port: 5173 }]);
  expect(devServers().map((s) => s.url)).toEqual(["https://localhost:8443/"]);
});

it("says why one could not be stopped", async () => {
  core.refuses = true;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Stop localhost:5173" }));
  expect(await screen.findByText("Nagi did not start this one.")).toBeTruthy();
  expect(screen.getByText("localhost:5173")).toBeTruthy();
});

it("looks again while it is on screen, and not afterwards", async () => {
  vi.useFakeTimers();
  core.servers = [];
  const { unmount } = show();
  await vi.advanceTimersByTimeAsync(10);
  expect(screen.queryByText("Dev servers")).toBeNull();
  core.servers = [server(3000, "Tides", true)];
  await vi.advanceTimersByTimeAsync(3_100);
  expect(screen.getByText("localhost:3000")).toBeTruthy();
  const before = asked();
  unmount();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked()).toBe(before);
});

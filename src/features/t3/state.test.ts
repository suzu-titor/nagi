/** Where Build is sent, one place after the other, and what is asked for only once. */
import { beforeEach, expect, it, vi } from "vitest";
import { call } from "../../lib/ipc";
import { newThread, openThread, startThread } from "./state";

vi.mock("../../lib/ipc", () => ({
  AppError: class extends Error {},
  call: vi.fn(async () => null),
  on: vi.fn(async () => () => {}),
}));
const calls = (name: string) =>
  vi
    .mocked(call)
    .mock.calls.filter(([command]) => (command as string) === name)
    .map(([, args]) => args as unknown as Record<string, unknown>);

beforeEach(() => {
  vi.mocked(call)
    .mockReset()
    .mockResolvedValue(null as never);
});

it("goes to one place at a time, and leaves out one that was overtaken", async () => {
  let arrive = () => {};
  vi.mocked(call).mockImplementationOnce(
    () => new Promise((done) => (arrive = () => done(null as never))) as never,
  );
  const first = newThread("harbour");
  await vi.waitFor(() => expect(calls("t3_go")).toHaveLength(1));
  const second = openThread("a");
  const third = openThread("b");
  expect(calls("t3_go")).toHaveLength(1);
  arrive();
  await Promise.all([first, second, third]);
  expect(calls("t3_go")).toEqual([{ workspaceId: "harbour" }, { threadId: "b" }]);
});

it("goes on after a place that could not be reached", async () => {
  vi.mocked(call).mockRejectedValueOnce(new Error("gone"));
  await expect(openThread("a")).rejects.toThrow("gone");
  await openThread("b");
  expect(calls("t3_go").at(-1)).toEqual({ threadId: "b" });
});

it("asks again under the same name when the answer was lost, and under a new one after it", async () => {
  const start = { workspaceId: "harbour", message: "Build a clock", send: true };
  vi.mocked(call).mockRejectedValueOnce(new Error("no answer"));
  await expect(startThread(start)).rejects.toThrow();
  vi.mocked(call).mockResolvedValue("t1" as never);
  await startThread(start);
  await startThread(start);
  const names = calls("t3_start").map((asked) => asked.request);
  expect(names[1]).toBe(names[0]);
  expect(names[2]).not.toBe(names[1]);
});

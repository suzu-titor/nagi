// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const found = (ready: boolean) => ({
  current: "0.5.0",
  found: { version: "0.6.0", notes: "Faster", ready },
});
const core = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  calls: [] as string[],
}));
vi.mock("../../lib/ipc", async (original) => {
  const { AppError } = await original<typeof import("../../lib/ipc")>();
  return {
    AppError,
    on: vi.fn(async () => () => {}),
    call: vi.fn(async (command: string) => {
      core.calls.push(command);
      const answer = core.answers[command] ?? null;
      if (answer instanceof Error) throw new AppError("unavailable", answer.message);
      return answer;
    }),
  };
});
const { GeneralSettings } = await import("./General");
const { setUpdate, setFailed } = await import("./updates");
const { onFlush } = await import("../../lib/flush");

const button = (name: string) => screen.getByRole("button", { name });
beforeEach(() => {
  // jsdom has no dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  core.calls = [];
  core.answers = { update_status: { current: "0.5.0", found: null } };
  setUpdate(null);
  setFailed(null);
});
afterEach(cleanup);

it("says which version this is, and when it is the newest", async () => {
  core.answers.update_check = { current: "0.5.0", found: null };
  render(() => <GeneralSettings />);
  await screen.findByText("Nagi 0.5.0");
  fireEvent.click(button("Check now"));
  await screen.findByText("This is the newest version.");
  expect(core.calls).not.toContain("update_fetch");
});

it("updates only when asked to, and saves everything before it closes", async () => {
  core.answers.update_check = found(false);
  core.answers.update_fetch = found(true);
  const stop = onFlush(async () => core.calls.push("saved"));
  render(() => <GeneralSettings />);
  await screen.findByText("Nagi 0.5.0");
  fireEvent.click(button("Check now"));
  await screen.findByText("Nagi 0.6.0 is out.");
  expect(core.calls).not.toContain("update_fetch");
  fireEvent.click(button("Update…"));
  expect(screen.getByText("Faster")).toBeTruthy();
  fireEvent.click(button("Update and restart"));
  await waitFor(() => expect(core.calls).toContain("update_install"));
  const order = core.calls.filter((c) => /fetch|saved|install/.test(c));
  expect(order).toEqual(["update_fetch", "saved", "update_install"]);
  stop();
});

it("says why it could not ask", async () => {
  core.answers.update_check = new Error("Couldn't reach GitHub. Check your connection.");
  render(() => <GeneralSettings />);
  await screen.findByText("Nagi 0.5.0");
  fireEvent.click(button("Check now"));
  await screen.findByText("Couldn't reach GitHub. Check your connection.");
  expect((button("Check now") as HTMLButtonElement).disabled).toBe(false);
});

// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { call, heard } = vi.hoisted(() => ({
  call: vi.fn(),
  heard: new Map<string, (value: unknown) => void>(),
}));
vi.mock("../../lib/ipc", () => ({
  call,
  on: async (name: string, hear: (value: unknown) => void) => {
    heard.set(name, hear);
    return () => heard.delete(name);
  },
}));

import { ManagerSheet } from "./ManagerSheet";
import { closeManager, openManager, toggleManager } from "./manager";

const said = () => call.mock.calls.map(([command]) => command);

beforeEach(() => {
  call.mockReset();
  call.mockImplementation(async (command: string) =>
    command === "passwords_open" ? "passwords-7" : null,
  );
  render(() => (
    <>
      <button type="button" class="pw-button">
        Mark
      </button>
      <ManagerSheet />
    </>
  ));
});
afterEach(async () => {
  await closeManager();
  cleanup();
});

it("puts the manager's page in a sheet of the browser and rounds it to match", async () => {
  openManager();
  expect(screen.getByRole("dialog")).toBeTruthy();
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("passwords_open", {
      place: { x: expect.any(Number), y: expect.any(Number), width: 0, height: 0 },
    }),
  );
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "frame_corners",
      expect.objectContaining({ id: "passwords-7" }),
    ),
  );
  fireEvent(window, new Event("resize"));
  await waitFor(() => expect(said()).toContain("passwords_place"));
});

it("closes on a second press, a press elsewhere, and Escape in the page itself", async () => {
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  toggleManager();
  await waitFor(() => expect(said()).toContain("passwords_open"));
  toggleManager();
  await closed();
  expect(said()).toContain("passwords_close");

  toggleManager();
  fireEvent.pointerDown(document.body);
  await closed();

  toggleManager();
  heard.get("passwords:close")?.(null);
  await closed();
});

it("says why there is nothing to show", async () => {
  call.mockImplementation(async (command: string) => {
    if (command === "passwords_open") throw new Error("Your password manager is not here yet.");
    return null;
  });
  openManager();
  expect((await screen.findByRole("alert")).textContent).toContain("not here yet");
});

it("takes a page away that arrives after the sheet has gone", async () => {
  let arrive = (_: string) => {};
  call.mockImplementation((command: string) =>
    command === "passwords_open"
      ? new Promise<string>((done) => {
          arrive = done;
        })
      : Promise.resolve(null),
  );
  openManager();
  await waitFor(() => expect(said()).toContain("passwords_open"));
  await closeManager();
  call.mockClear();
  arrive("passwords-8");
  await waitFor(() => expect(said()).toEqual(["passwords_close"]));
});

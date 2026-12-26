// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { onFlush } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { editing, setEditing, setUsers, setWarning, switchTo, users, warning } from "./state";
import { Chooser, UserDialogs } from "./Users";

vi.mock("../../lib/ipc", () => ({ call: vi.fn(), on: vi.fn() }));
vi.mock("../notebook", () => ({ unsavedPages: () => 0 }));
const first = { id: "first", name: "Me", symbol: "●" };
const second = { id: "other", name: "Avery", symbol: "◇" };
const list = {
  users: [first, second],
  current: first.id,
  ask: true,
  choose: true,
  repaired: false,
};
afterEach(() => {
  cleanup();
  setEditing(undefined);
  setWarning(undefined);
  setUsers(undefined);
  vi.resetAllMocks();
});

it("offers the current user without restarting", () => {
  setUsers(list);
  render(() => <Chooser />);
  const button = screen.getByRole("button", { name: /Me/ });
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(users()?.choose).toBe(false);
  expect(call).not.toHaveBeenCalled();
});
it("keeps the first user's folder even while another user is active", () => {
  setUsers({ ...list, current: second.id });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  setEditing(first);
  render(() => <UserDialogs />);
  expect(screen.queryByText("Delete user")).toBeNull();
  expect(editing()?.id).toBe("first");
});
it("stays open if a draft fails to save", async () => {
  setUsers(list);
  const off = onFlush(async () => {
    throw new Error("disk full");
  });
  try {
    await switchTo(second);
    expect(call).not.toHaveBeenCalled();
  } finally {
    off();
  }
});
it("requires an explicit choice before interrupting work", async () => {
  setUsers(list);
  vi.mocked(call).mockRejectedValueOnce(new Error("busy"));
  await switchTo(second);
  expect(warning()).toEqual(second);
  expect(call).toHaveBeenCalledWith("user_change", {
    action: { kind: "switch", id: "other", stop: false },
  });
});

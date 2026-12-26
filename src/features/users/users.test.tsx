// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onFlush } from "../../lib/flush";
import { AppError, call } from "../../lib/ipc";
import { showToast } from "../../ui";
import { UserDialogs } from "./Dialogs";
import {
  menu,
  setEditing,
  setUsers,
  setWarning,
  switchTo,
  userMenu,
  users,
  warning,
} from "./state";
import { UserSettings } from "./UserSettings";
import { Chooser, UserMark } from "./Users";

vi.mock("../../lib/ipc", async (real) => ({
  ...(await real<object>()),
  call: vi.fn(),
  on: vi.fn(),
}));
vi.mock("../../ui", async (real) => ({ ...(await real<object>()), showToast: vi.fn() }));
for (const observer of ["ResizeObserver", "IntersectionObserver"]) {
  vi.stubGlobal(
    observer,
    class {
      observe() {}
      disconnect() {}
    },
  );
}
let unsaved = 0;
vi.mock("../notebook", () => ({ unsavedPages: () => unsaved }));

const first = { id: "first", name: "Me", symbol: "sun", used: 0 };
const avery = { id: "other", name: "Avery", symbol: "wave", used: 0 };
const kim = { id: "third", name: "Kim", symbol: "leaf", used: 0 };
const list = {
  ...{ users: [first, avery, kim], current: "other", ask: true, choose: true, repaired: false },
};
const root = document.createElement("div");
root.id = "root";
const said = () => vi.mocked(showToast).mock.calls.map((c) => c[0]);

beforeEach(() => {
  document.body.append(root);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  setEditing(undefined);
  setWarning(undefined);
  setUsers(undefined);
  unsaved = 0;
  vi.resetAllMocks();
});

it("starts the question on whoever was here last, and opens them without a restart", () => {
  setUsers(list);
  render(() => <Chooser />);
  const last = screen.getByRole("button", { name: "Avery" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Kim" }));
  fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Me" }));
  fireEvent.click(last);
  expect(users()?.choose).toBe(false);
  expect(call).not.toHaveBeenCalled();
});

it("shows no names to someone who is alone", () => {
  setUsers({ ...list, users: [first], current: "first" });
  expect(userMenu()).toEqual([]);
  render(() => (
    <>
      <UserMark />
      <UserSettings />
    </>
  ));
  expect(screen.getByRole("button", { name: "Users, Me" }).textContent).toBe("");
  expect(screen.queryByRole("switch")).toBeNull();
});

it("offers everybody in the menu, with the one who is here checked", () => {
  setUsers(list);
  const rows = menu().filter((i) => typeof i === "object" && "checked" in i && i.checked);
  expect(rows).toMatchObject([{ label: "Avery" }]);
  expect(userMenu()).toMatchObject([{ label: "Avery" }]);
});

it("says why the first user and the open one stay, and deletes another only after asking", async () => {
  setUsers(list);
  render(() => <UserDialogs />);
  setEditing(first);
  expect(screen.queryByText("Delete user")).toBeNull();
  screen.getByText(/first user/);
  setEditing(avery);
  expect(screen.queryByText("Delete user")).toBeNull();
  screen.getByText(/switch to another one first/);
  setEditing(kim);
  fireEvent.click(screen.getByText("Delete user"));
  screen.getByText(/Everything Nagi keeps for Kim goes to the Recycle Bin/);
  expect(call).not.toHaveBeenCalled();
  vi.mocked(call).mockResolvedValueOnce({ ...list, users: [first, avery] });
  fireEvent.click(screen.getByText("Delete Kim"));
  await waitFor(() => expect(users()?.users).toHaveLength(2));
  expect(call).toHaveBeenCalledWith("user_change", { action: { kind: "delete", id: "third" } });
});

it("does not bring the question back when the list changes", async () => {
  setUsers({ ...list, choose: false });
  render(() => <UserDialogs />);
  setEditing({ id: "", name: "", symbol: "moon", used: 0 });
  fireEvent.input(screen.getByLabelText("Name"), { target: { value: "  Robin " } });
  fireEvent.click(screen.getByLabelText("Boat"));
  const robin = { id: "new", name: "Robin", symbol: "boat", used: 0 };
  vi.mocked(call).mockResolvedValueOnce({ ...list, users: [...list.users, robin], choose: true });
  fireEvent.submit(screen.getByLabelText("Name"));
  await waitFor(() => expect(said()).toEqual(["Robin was added"]));
  expect(users()?.choose).toBe(false);
  expect(call).toHaveBeenCalledWith("user_change", {
    action: { kind: "save", id: null, name: "Robin", symbol: "boat" },
  });
});

it("stays when something could not be saved, and lets go of the window", async () => {
  setUsers(list);
  const off = onFlush(async () => {
    throw new Error("disk full");
  });
  await switchTo(kim);
  off();
  unsaved = 1;
  await switchTo(kim);
  expect(call).not.toHaveBeenCalled();
  expect(said()).toHaveLength(2);
  expect(root.hasAttribute("inert")).toBe(false);
});

it("saves first, takes no more typing, and asks before it stops work", async () => {
  setUsers(list);
  const order: string[] = [];
  const off = onFlush(async () => order.push(`saved, inert ${root.hasAttribute("inert")}`));
  vi.mocked(call).mockImplementation(async () => {
    order.push("switch");
    throw new AppError("internal", "busy");
  });
  await switchTo(kim);
  off();
  expect(order).toEqual(["saved, inert true", "switch"]);
  expect(warning()).toEqual(kim);
  expect(root.hasAttribute("inert")).toBe(false);
  vi.mocked(call).mockReturnValueOnce(new Promise(() => {}));
  void switchTo(kim, true);
  await waitFor(() =>
    expect(call).toHaveBeenLastCalledWith("user_change", {
      action: { kind: "switch", id: "third", stop: true },
    }),
  );
  expect(root.hasAttribute("inert")).toBe(true);
});

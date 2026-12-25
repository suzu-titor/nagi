// @vitest-environment jsdom
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ShieldButton } from "./ShieldButton";

let blocked = 0;
vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async () => ({ tabId: "t", on: true, siteOn: true, blocked })),
  on: vi.fn(async () => () => {}),
}));
afterEach(cleanup);

const show = () =>
  render(() => <ShieldButton tabId="t" url="https://example.org/" onReload={() => {}} />);

it("writes how many were blocked beside the shield, and past a hundred only in its name", async () => {
  blocked = 12;
  show();
  await screen.findByRole("button", { name: "12 blocked on this page" });
  expect(screen.getByText("12")).toBeTruthy();
  cleanup();
  blocked = 240;
  show();
  await screen.findByRole("button", { name: "240 blocked on this page" });
  expect(screen.getByText("99+")).toBeTruthy();
});

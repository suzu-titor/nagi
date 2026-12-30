// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { tileTabs } from "./sites";
import { linkTile, tileOf } from "./tile-tabs";

const site = { id: "mail", url: "https://mail.example/" };
const tab = (id: string, url: string) => ({ id, url, pinned: true });

beforeEach(() => localStorage.clear());

it("knows the tab of a pinned site also after it has led elsewhere", () => {
  const all = [tab("a", "https://sign-in.example/"), tab("b", "https://mail.example/inbox")];
  linkTile("a", "mail");
  expect(tileTabs(all, [site], (t) => t.url, tileOf).get("mail")).toBe("a");
  linkTile("a", null);
  expect(tileTabs(all, [site], (t) => t.url, tileOf).get("mail")).toBe("b");
});

it("leaves a tab whose pinned site is gone to the site it is on", () => {
  linkTile("b", "removed");
  const all = [tab("b", "https://mail.example/inbox")];
  expect(tileTabs(all, [site], (t) => t.url, tileOf).get("mail")).toBe("b");
});

import { describe, expect, it } from "vitest";
import native from "../../../src-tauri/src/keys.rs?raw";
import { isMac } from "../../lib/platform";
import { KEY_ACTIONS, PAGE_TOOLS, WINDOW_KEYS } from "./shortcuts";

const listed = (name: string) => {
  const list = new RegExp(`${name}: &\\[&str\\] = &\\[([\\s\\S]*?)\\];`).exec(native)?.[1] ?? "";
  return [...list.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(([, c]) => c?.replaceAll("\\\\", "\\"));
};

const forPlatform = (keys: (string | undefined)[]) =>
  isMac() ? keys.map((combo) => combo?.replace(/(^|\+)ctrl(\+|$)/g, "$1meta$2")) : keys;

describe("shortcuts a page hands over before Nagi has spoken", () => {
  it("are the ones Nagi comes with", () => {
    const own = [...KEY_ACTIONS.filter((a) => !a.when).flatMap((a) => a.keys), ...WINDOW_KEYS];
    expect(forPlatform(listed("DEFAULTS")).sort()).toEqual(own.sort());
  });
  it("leave finding and zooming to apps and PDFs", () => {
    const own = KEY_ACTIONS.filter((a) => PAGE_TOOLS.has(a.id)).flatMap((a) => a.keys);
    expect(forPlatform(listed("TOOLS")).sort()).toEqual(own.sort());
  });
});

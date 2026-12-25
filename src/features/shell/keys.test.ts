import { describe, expect, it } from "vitest";
import native from "../../../src-tauri/src/keys.rs?raw";
import { KEY_ACTIONS, WINDOW_KEYS } from "./shortcuts";

describe("shortcuts a page hands over before Nagi has spoken", () => {
  it("are the ones Nagi comes with", () => {
    const list = /DEFAULTS: &\[&str\] = &\[([\s\S]*?)\];/.exec(native)?.[1] ?? "";
    const forwarded = [...list.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(([, c]) =>
      c?.replaceAll("\\\\", "\\"),
    );
    const own = [...KEY_ACTIONS.flatMap((a) => a.keys), ...WINDOW_KEYS];
    expect(forwarded.sort()).toEqual(own.sort());
  });
});

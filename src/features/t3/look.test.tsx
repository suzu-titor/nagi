// @vitest-environment jsdom
/** Build is told where the person has the sidebar, and whether it hides itself. */
import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { setSettings } from "../../lib/app-state";
import type { T3Look } from "../../lib/commands/t3";
import { call } from "../../lib/ipc";
import { FRAME, type Frame } from "../../lib/prefs/frame";
import { SETTINGS } from "../../lib/settings";
import { followLook } from "./look";

vi.mock("../../lib/ipc", () => ({
  AppError: class extends Error {},
  call: vi.fn(async () => null),
  on: vi.fn(async () => () => {}),
}));

const arrange = (frame: Partial<Frame>) =>
  setSettings({ ...SETTINGS, frame: { ...FRAME, ...frame } });
const last = () => {
  const [, args] = vi.mocked(call).mock.calls.findLast(([name]) => name === "t3_look") ?? [];
  return (args as { look: T3Look } | undefined)?.look;
};

afterEach(() => setSettings(null));

it("follows the sidebar at once, with the tabs in it or along the top", () => {
  arrange({});
  const stop = createRoot((stop) => {
    followLook();
    return stop;
  });
  expect(last()).toMatchObject({ side: "left", hides: false });
  arrange({ tabs: "right", sidebar: "right" });
  expect(last()).toMatchObject({ side: "right", hides: false });
  arrange({ tabs: "top", sidebar: "right", compact: true });
  expect(last()).toMatchObject({ side: "right", hides: true });
  stop();
});

it("tells of the model, the size of the text and of motion", () => {
  setSettings({
    ...SETTINGS,
    ai: { ...SETTINGS.ai, buildProvider: "codex", buildModel: "big" },
    look: { ...SETTINGS.look, textSize: 1.25 },
  });
  const stop = createRoot((stop) => {
    followLook();
    return stop;
  });
  expect(last()).toMatchObject({ usual: "codex", model: "big", scale: 1.25, still: false });
  stop();
});

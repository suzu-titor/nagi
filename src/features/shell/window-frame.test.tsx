// @vitest-environment jsdom
import { render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { useWindowFrame } from "./window-frame";

const calls = vi.hoisted(() => [] as [string, unknown][]);
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<object>()),
  on: async () => () => {},
  call: async (command: string, args?: unknown) => {
    calls.push([command, args]);
    return null;
  },
}));

afterEach(() => vi.restoreAllMocks());

it("moves the window by a draggable region that the engine leaves to the page", () => {
  const styles = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
    const says = (element as HTMLElement).dataset.region ?? "";
    return Object.assign(Object.create(styles(element)), { getPropertyValue: () => says });
  });
  const App = () => {
    useWindowFrame();
    return (
      <div data-region="drag">
        <span>Empty</span>
        <button type="button" data-region="no-drag">
          Back
        </button>
      </div>
    );
  };
  const { getByText } = render(App);
  const said = (command: string) => calls.filter(([one]) => one === command);
  const at = (type: string, clientX: number, buttons = 1) =>
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 5, buttons });
  const pull = (element: HTMLElement) => {
    element.dispatchEvent(at("pointerdown", 10));
    element.dispatchEvent(at("pointermove", 11));
    const early = said("frame_drag").length;
    element.dispatchEvent(at("pointermove", 30));
    element.dispatchEvent(at("pointerup", 30, 0));
    return early;
  };

  pull(getByText("Back"));
  getByText("Back").dispatchEvent(at("dblclick", 10));
  getByText("Back").dispatchEvent(at("contextmenu", 10));
  expect(said("frame_drag").concat(said("frame_action"), said("frame_menu"))).toEqual([]);

  expect(pull(getByText("Empty"))).toBe(0);
  expect(said("frame_drag")).toHaveLength(1);
  getByText("Empty").dispatchEvent(at("dblclick", 10));
  expect(said("frame_action")).toEqual([["frame_action", { action: "maximize" }]]);
  getByText("Empty").dispatchEvent(at("contextmenu", 10));
  expect(said("frame_menu")).toEqual([["frame_menu", { x: 10, y: 5 }]]);
});

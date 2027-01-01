// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const call = vi.hoisted(() => {
  // The pretend page of these tests has none.
  globalThis.DOMRect ??= class {
    constructor(
      public left = 0,
      public top = 0,
      public width = 0,
      public height = 0,
    ) {}
    get right() {
      return this.left + this.width;
    }
    get bottom() {
      return this.top + this.height;
    }
  } as never;
  return vi.fn();
});
const mine = vi.hoisted(() => ({ move: vi.fn(), drop: vi.fn(async () => {}), cancel: vi.fn() }));
vi.mock("../../lib/ipc", () => ({ call, on: async () => () => {} }));
vi.mock("./carry", () => ({ canLeave: () => true, carry: vi.fn(() => mine) }));
vi.mock("./picture", () => ({ modePicture: () => ({}) }));
vi.mock("../shell/layouts", () => ({ layoutOf: () => ({ label: "Build" }) }));

import { carry } from "./carry";
import { liftFromBuild } from "./from-build";

const home = () => new DOMRect(0, 750, 240, 50);
const along = (...all: [x: number, y: number, held: boolean, escape?: boolean][]) => {
  for (const [x, y, held, esc = false] of all)
    call.mockResolvedValueOnce({ x, y, held, escape: esc });
};
beforeEach(() => {
  call.mockReset();
  vi.clearAllMocks();
});

it("follows the pointer out of Build's page and lets go where it does", async () => {
  along([100, 770, true], [300, 600, true], [700, 400, true], [700, 400, false]);
  await liftFromBuild("build", home);
  expect(vi.mocked(carry).mock.calls[0]?.[0]).toEqual({ kind: "mode", mode: "build" });
  expect(mine.move).toHaveBeenCalledTimes(2);
  expect(mine.drop).toHaveBeenCalledWith(expect.objectContaining({ clientX: 700, clientY: 400 }));
  expect(mine.cancel).not.toHaveBeenCalled();
});

it("puts it back over the switch, on Escape, and when nothing is known of the pointer", async () => {
  along([100, 770, true], [120, 780, false]);
  await liftFromBuild("build", home);
  along([100, 770, true], [500, 300, true, true]);
  await liftFromBuild("build", home);
  along([100, 770, true]);
  call.mockRejectedValueOnce(new Error("gone"));
  await liftFromBuild("build", home);
  expect(mine.cancel).toHaveBeenCalledTimes(3);
  expect(mine.drop).not.toHaveBeenCalled();
});

it("starts nothing when the button was let go of already", async () => {
  along([100, 770, false]);
  await liftFromBuild("build", home);
  expect(carry).not.toHaveBeenCalled();
});

// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const cuts = vi.hoisted(() => [] as unknown[]);
vi.mock("../../ui/overlay", async (original) => ({
  ...(await original<typeof import("../../ui/overlay")>()),
  cutPages: vi.fn(async (hole: unknown) => {
    cuts.push(hole);
  }),
}));

import {
  type Box,
  createFollower,
  fitted,
  LEAST,
  saveBox,
  savedBox,
  unroll,
  usualBox,
} from "./place";

const big = { width: 1280, height: 800 };
beforeEach(() => {
  localStorage.clear();
  cuts.length = 0;
});

it("comes back on the screen when the window gets smaller, and goes back where it was", () => {
  const put = { x: 900, y: 500, width: 320, height: 260 };
  expect(fitted(put, big)).toEqual(put);
  const small = fitted(put, { width: 380, height: 420 });
  expect(small).toEqual({ x: 52, y: 152, width: 320, height: 260 });
  const least = fitted(put, { width: 200, height: 100 });
  expect(least).toEqual({ x: 8, y: 8, ...LEAST });
  // The place that was chosen is not lost over it.
  expect(fitted(put, big)).toEqual(put);
});

it("keeps its place, and begins at the right when that cannot be read", () => {
  const put = { x: 10, y: 80, width: 300, height: 300 };
  saveBox(put);
  expect(savedBox()).toEqual(put);
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{"x":"a"}');
  expect(savedBox()).toBeNull();
  expect(usualBox(big).x).toBeGreaterThan(big.width / 2);
});

it("opens the pages first, and goes only to the last of the places asked for", async () => {
  const seen: Box[] = [];
  const follower = createFollower(
    (box) => {
      expect(cuts.at(-1)).toMatchObject(box);
      seen.push(box);
    },
    () => 10,
  );
  const at = (x: number) => ({ x, y: 0, width: 300, height: 200 });
  for (let x = 0; x < 20; x++) follower.to(at(x));
  await vi.waitFor(() => expect(seen.at(-1)).toEqual(at(19)));
  expect(seen.length).toBeLessThan(5);
  follower.to(at(30));
  follower.end();
  await new Promise((done) => setTimeout(done, 120));
  expect(cuts.at(-1)).toBeNull();
  expect(seen).not.toContainEqual(at(30));
});

it("unrolls to its end, at once when nothing may move", async () => {
  const parts: number[] = [];
  unroll(0, 1, 0, (part) => parts.push(part));
  expect(parts).toEqual([1]);
  parts.length = 0;
  unroll(0, 1, 80, (part) => parts.push(part));
  await vi.waitFor(() => expect(parts.at(-1)).toBe(1));
  expect(parts).toEqual([...parts].sort((a, b) => a - b));
  const stop = unroll(1, 0, 80, (part) => parts.push(part));
  stop();
  const now = parts.length;
  await new Promise((done) => setTimeout(done, 120));
  expect(parts.length).toBe(now);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { chromiumOf, compare, judge } from "./behind.mjs";

const DAY = 86_400_000;
const now = 100 * DAY;
const release = (version, ago) => ({
  version,
  milestone: Number(version.split(".")[0]),
  time: now - ago * DAY,
});
const build = (version, channel = "stable") => ({
  cef_version: `x+chromium-${version}`,
  chromium_version: version,
  channel,
});

test("versions are compared as numbers", () => {
  assert.ok(compare("156.0.8078.99", "156.0.8078.149") < 0);
  assert.equal(compare("1.2.3.4", "1.2.3.4"), 0);
  assert.equal(chromiumOf("156.0.35+gee+chromium-156.0.8078.149"), "156.0.8078.149");
});

test("the newest of its branch is current, though Chrome itself is further", () => {
  const said = judge("156.0.1.9", [release("156.0.1.9", 3), release("159.0.2.1", 1)], [], now);
  assert.equal(said.behind, false);
});

test("a missed update is told with its age, and which CEF has it", () => {
  const releases = [release("156.0.1.9", 9), release("156.0.1.10", 5), release("156.0.1.12", 2)];
  const builds = [build("156.0.1.10"), build("160.0.1.1", "beta")];
  const said = judge("156.0.1.9", releases, builds, now);
  assert.deepEqual([said.behind, said.days, said.missed.length], [true, 5, 2]);
  assert.equal(said.sameBranch.chromium_version, "156.0.1.10");
});

test("a branch that gets no more updates is behind", () => {
  const said = judge("150.0.1.9", [release("150.0.1.9", 60), release("159.0.2.1", 1)], [], now);
  assert.deepEqual([said.behind, said.ended], [true, true]);
});

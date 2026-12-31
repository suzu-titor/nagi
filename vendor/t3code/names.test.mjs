import assert from "node:assert/strict";
import { test } from "node:test";
import { renamed } from "./names.mjs";

test("says Nagi where upstream says its own name", () => {
  assert.equal(renamed("T3 Code could not start."), "Nagi could not start.");
  const list = "T3 never writes it, and T3's list";
  assert.equal(renamed(list), "Nagi never writes it, and Nagi's list");
});

test("leaves its makers, their products and code alone", () => {
  for (const text of [
    "based on the open source T3 Code by T3 Tools Inc.",
    "T3 Chat",
    "Open T3 Code on the other computer",
    "T3 Connect",
    "T3CODE_HOME t3code T3Wordmark",
    'label === "T3"',
  ]) {
    assert.equal(renamed(text), text);
  }
});

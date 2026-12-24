// The start and end every desktop test file shares.
import { test } from "node:test";
import { site, steps, suite } from "./suite.mjs";
import { screen } from "./ui.mjs";

/**
 * One app, one disposable data folder, one local site. Steps build on each other
 * unless `inOrder` is false.
 */
export function part(name, work, { inOrder = true } = {}) {
  test(name, { timeout: 420_000 }, async (t) => {
    const run = suite(name.replace(/\W+/g, "-"));
    const docs = await site();
    t.after(async () => {
      docs.close();
      await run.cleanup();
    });
    await work({ run, docs, ui: screen(run), step: steps(t, run, { inOrder }) });
  });
}

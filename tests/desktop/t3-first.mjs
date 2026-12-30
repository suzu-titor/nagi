// The first start of Build on a PC: with the empty database that ships, and with one the service has
// to make itself. It needs the service (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, made, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("t3-first", async ({ run, ui, step }) => {
  const b = build(run);
  const folder = join(run.data, "build/userdata");
  const took = {};
  const first = async (name) => {
    await b.start();
    const began = performance.now();
    const status = await run.app.invoke("t3_ensure");
    took[name] = Math.round(performance.now() - began);
    assert.equal(status.state, "ready", status.message);
  };

  await step("the database that ships is taken, and Build opens with it", async () => {
    assert.ok(statSync(join(made, "fresh.sqlite")).size > 100_000);
    await first("the very first, with the database that ships");
    await run.app.openSample();
    await ui.layout("Build").click();
    await b.shown();
    await run.shot("first");
    await run.app.close();
  });

  await step("a start after that", async () => {
    await first("the second");
    await run.app.close();
  });

  await step("without it the service makes its own", async () => {
    rmSync(join(run.data, "build"), { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    // Whatever is there of an earlier one keeps the new one away.
    writeFileSync(join(folder, "left.sqlite"), "");
    await first("a new one, made by the service");
    assert.ok(existsSync(join(folder, "statev2.sqlite")));
    for (const [name, ms] of Object.entries(took)) console.log(`${ms} ms: ${name}`);
  });
});

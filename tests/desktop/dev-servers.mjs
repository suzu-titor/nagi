// Dev servers are found by themselves with their port and project, open in the Browser tool,
// and one that Nagi started is stopped with a press.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

const SERVER = `require("node:http").createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<title>Harbour server</title><h1>It serves</h1>");
}).listen(Number(process.argv[2]), "127.0.0.1");`;
const free = () =>
  new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
const serves = (port) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    (r) => r.ok,
    () => false,
  );

part("dev-servers", async ({ run, ui, step }) => {
  let project;
  let other;
  const [ours, theirs] = [await free(), await free()];
  const page = () => ui.page();
  const list = () => page().getByRole("region", { name: "Dev servers" });
  const row = (port) =>
    list().getByRole("button", { name: `Open localhost:${port} of ${project.name}` });
  const stop = (port) => list().getByRole("button", { name: `Stop localhost:${port}` });

  try {
    await step("both are found, whoever started them", async () => {
      await run.start();
      project = await ui.openSample({ copies: false });
      writeFileSync(join(project.path, "serve.cjs"), SERVER);
      const command = `& "${process.execPath}" serve.cjs ${ours}`;
      await run.app.invoke("script_save", {
        workspaceId: project.id,
        scripts: [{ id: "", name: "Serve", command, onWorktree: false, url: null }],
      });
      await page().getByRole("radio", { name: "Build", exact: true }).first().click();
      await page().getByRole("button", { name: "Details" }).first().click();
      assert.equal(await list().count(), 0);
      await page().getByRole("button", { name: "Serve", exact: true }).click();
      other = spawn(process.execPath, [join(project.path, "serve.cjs"), String(theirs)]);
      await until(async () => (await serves(ours)) && (await serves(theirs)), "both to serve");
      await row(ours).waitFor({ timeout: 20_000 });
      await row(theirs).waitFor({ timeout: 20_000 });
      assert.equal(await stop(theirs).count(), 0, "one that Nagi did not start");
      await run.shot("both are found");
    });

    await step("a press opens it in the Browser tool", async () => {
      await row(ours).click();
      const tab = await until(
        async () => (await run.app.pagesNow()).find((p) => p.url() === `http://localhost:${ours}/`),
        "the page",
      );
      await tab.getByRole("heading", { name: "It serves" }).waitFor();
      await page().locator('.bf-surface[data-tool="browser"]').waitFor();
      await run.shot("opened");
    });

    await step("a press stops it, and the other goes on", async () => {
      // The card steps aside for the tool where there is no room for both.
      await page().getByRole("button", { name: "Close right panel" }).click();
      await stop(ours).click();
      await until(async () => !(await serves(ours)), "it to stop");
      await row(ours).waitFor({ state: "detached" });
      assert.ok(await serves(theirs));
      await assert.rejects(run.app.invoke("servers_stop", { port: theirs }), /did not start/);
      assert.ok(await serves(theirs));
      other.kill();
      await until(async () => (await list().count()) === 0, "the list to go", 20_000);
    });
  } finally {
    other?.kill();
  }
});

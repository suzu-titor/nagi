// Tool servers for builds: added in Settings, tested for real, handed to a build and kept from
// the others. The assistant is SIMULATED. The tool server is a small real one.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

const SECRET = "a-made-up-key";
const SERVER = `
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (process.env.TIDE_KEY !== "${SECRET}") process.exit(1);
  if (method === "initialize") say(id, { protocolVersion: "2025-06-18", capabilities: {} });
  if (method === "tools/list") say(id, { tools: [{ name: "look" }, { name: "measure" }] });
});`;

part("tools", async ({ run, ui, step }) => {
  let project;
  const call = (command, args) => run.app.invoke(command, args);
  const build = async (kind, text) => {
    const { id: threadId } = await call("thread_create", {
      workspaceId: project.id,
      origin: "build",
    });
    await call("thread_set_place", { threadId, place: { kind } });
    const before = run.agent("run").length;
    await call("agent_start", {
      ...{ threadId, provider: "claude", model: null, text, prompt: text, context: [] },
      ...{ earlier: [], continueRunId: null, helpers: false },
    });
    await until(() => run.agent("run").length > before, "the build", 30_000);
    await until(
      async () => {
        const { runs } = await call("thread_open", { workspaceId: project.id, threadId });
        return runs[0].state === "done";
      },
      "the build to be done",
      30_000,
    );
    return run.agent("run").at(-1);
  };

  await step("a pasted piece of JSON becomes a server that works", async () => {
    await run.start();
    project = await ui.openSample({ copies: false });
    const file = join(run.root, "tide-server.cjs");
    writeFileSync(file, SERVER);
    const page = run.app.ui;
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Tools for builds", exact: true }).last().click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const json = { tide: { command: "node", args: [file], env: { TIDE_KEY: "<your key>" } } };
    await page.getByLabel("Command or address").fill(JSON.stringify({ mcpServers: json }));
    await page.getByLabel("Value of TIDE_KEY").fill(SECRET);
    await page.getByRole("button", { name: "Add and test" }).click();
    await page.getByText("It works, with 2 tools").waitFor({ timeout: 30_000 });
    await run.shot("works");
    const told = JSON.stringify(await call("tools_list"));
    assert.ok(told.includes("TIDE_KEY") && !told.includes(SECRET));
    await page.keyboard.press("Escape");
  });

  await step("a build in the project folder gets it, and one in Nagi's copy does not", async () => {
    await build("copy", "[simulate: session] Look.");
    assert.equal(run.agent("tools").length, 0);
    await build("project", "[simulate: session] Look.");
    const [{ servers }] = run.agent("tools");
    assert.equal(servers.tide.env.TIDE_KEY, SECRET);
    const [{ id }] = await call("tools_list");
    await call("tools_use", { id, workspaceId: project.id, on: false });
    await build("project", "[simulate: session] Look again.");
    assert.equal(run.agent("tools").length, 1);
  });

  await step("no key is kept in the open", async () => {
    await run.close();
    const all = readdirSync(run.data, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && !f.parentPath.includes("EBWebView"))
      .map((f) => join(f.parentPath, f.name));
    const holding = (text) => all.filter((f) => readFileSync(f).includes(text));
    // Its name stands in the database, or in the part that is not written into it yet.
    assert.ok(holding("TIDE_KEY").length > 0);
    assert.deepEqual(holding(SECRET), []);
    await run.start();
  });

  await step("$ offers a skill, and the build is told which one", async () => {
    await ui.openProject(project.name);
    await ui.layout("Build").click();
    const box = ui.box("Build");
    await box.click();
    await box.pressSequentially("[simulate: session] Use $tide");
    await run.app.ui.getByRole("option", { name: /tide-check/ }).waitFor({ timeout: 30_000 });
    await run.shot("skills");
    await run.app.ui.keyboard.press("Enter");
    const before = run.agent("run").length;
    await run.app.ui.keyboard.press("Enter");
    await until(() => run.agent("run").length > before, "the build", 30_000);
    assert.match(
      run.agent("run").at(-1).prompt,
      /Use these skills, named above with \$: tide-check/,
    );
  });
});

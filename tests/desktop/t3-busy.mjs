// On a busy computer the copy of the files takes long, and the agent waits for it. It needs the
// service (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("t3-busy", async ({ run, ui, step }) => {
  const b = build(run);
  let path;
  const write = async (message) => {
    const project = await run.app.invoke("workspace_open_folder", { path });
    await run.app.invoke("workspace_set_trusted", { id: project.id, trusted: true });
    const began = Date.now();
    const id = await run.app.invoke("t3_start", {
      ...{ workspaceId: project.id, title: null, message, attachments: [], model: null },
      ...{ permissions: "full", place: "project" },
    });
    return { id, began };
  };

  await step("the agent begins only once there is a copy of the files", async () => {
    await b.start({ env: { NAGI_HOLD_COPIES: "9000" } });
    await run.app.openSample();
    // Started from Browse, in the project that is open there. Build is not on screen until the
    // turn is over, and then shows this conversation by itself.
    path = (await run.app.invoke("workspace_list")).find((one) => one.path).path;
    writeFileSync(join(path, "notes.md"), "one\n");
    const { id, began } = await write("write notes.md");
    await until(() => b.agent("prompt").length === 1, "the agent to begin", 60_000);
    assert.ok(Date.now() - began >= 9_000, "it began before the copy was there");
    await b.thread(id, (one) => one.state === "done");
    await ui.layout("Build").click();
    const page = await b.shown();
    await page.getByText("1 file changed").first().waitFor();
    await page.getByRole("button", { name: "Undo files", exact: true }).first().click();
    await until(() => readFileSync(join(path, "notes.md"), "utf8") === "one\n", "the old file");
  });
});

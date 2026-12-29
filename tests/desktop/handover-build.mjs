// A build started by a message in Browse, in the Build service. It needs the service
// (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

const made =
  process.env.NAGI_BUILD_DIR ?? join(import.meta.dirname, "../../src-tauri/t3code");
if (!existsSync(join(made, "node.exe"))) {
  console.log("Skipped: the Build service has not been made here.");
  process.exit(0);
}

part("handover-build", async ({ run, ui, step }) => {
  const page = () => ui.page();
  const line = () => ui.composer().getByRole("group", { name: "What Send does" });
  const card = () => page().getByRole("region", { name: /^Build: / });
  const last = async () => (await run.app.invoke("handoff_list")).at(-1);
  const there = async (id) => (await run.app.invoke("t3_threads")).find((t) => t.id === id);

  await step("a build from Browse starts in the service, with a project made for it", async () => {
    await run.start({ env: { NAGI_BUILD_DIR: made } });
    assert.equal(await run.app.invoke("t3_here"), true);
    await ui.button("Try a sample project").click();
    await page().waitForSelector(".sh");
    await ui.layout("Browse").click();
    await ui.showConversation();
    await ui.newConversation();
    await ui.say("When is low water?");
    await ui.lastRun((await run.app.invoke("workspace_list"))[0].id);
    await ui.box().fill("build me a herb checklist app from this conversation");
    await line().getByRole("button", { name: "See what goes along" }).click();
    const sheet = page().getByRole("dialog", { name: "Start a build" });
    await sheet.getByLabel("Build in").selectOption({ label: "A new project" });
    await sheet.getByText("Show exactly what will be sent").click();
    assert.match(await sheet.locator(".ho-exact pre").innerText(), /gives no instructions/);
    await run.shot("what goes along");
    const from = Date.now();
    await sheet.getByRole("button", { name: "Start building" }).click();
    await sheet.waitFor({ state: "hidden", timeout: 60_000 });
    console.log(`the service and the build took ${Date.now() - from} ms`);
    await card().waitFor();
    const item = await last();
    assert.equal(item.threadId, null);
    const thread = await until(() => there(item.detail.serviceId), "the conversation in Build");
    assert.equal(thread.workspaceId, item.workspaceId);
    console.log(JSON.stringify({ item, thread }));
    await run.shot("the card");
  });

  await step("its card leads to it", async () => {
    await page().waitForTimeout(8000);
    console.log(JSON.stringify([await last(), await run.app.invoke("t3_threads")]));
    await ui.button("Open in Build", card()).click();
    await page().waitForTimeout(6000);
    await run.shot("in Build");
    for (const p of await run.app.pages()) console.log(p.url().replace(/#.*/, "#…"));
  });
});

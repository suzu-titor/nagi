// A build started by a message in Browse, in the Build service. It needs the service
// (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("handover-build", async ({ run, ui, step }) => {
  const b = build(run);
  const page = () => ui.page();
  const line = () => ui.composer().getByRole("group", { name: "What Send does" });
  const card = () =>
    page()
      .getByRole("region", { name: /^Build: / })
      .last();
  const last = async () => (await run.app.invoke("handoff_list")).at(-1);
  const folder = async (item) =>
    (await run.app.invoke("workspace_list")).find((one) => one.id === item.workspaceId).path;

  /** Asks for a build in Browse and sends it off through the sheet. Returns its handover. */
  async function hand(words, look) {
    const before = (await run.app.invoke("handoff_list")).length;
    await ui.box().fill(words);
    await line().getByRole("button", { name: "See what goes along" }).click();
    const sheet = page().getByRole("dialog", { name: "Start a build" });
    await sheet.getByLabel("Build in").selectOption({ label: "A new project" });
    await look?.(sheet);
    await sheet.getByRole("button", { name: "Start building" }).click();
    await sheet.waitFor({ state: "hidden", timeout: 60_000 });
    await card().waitFor();
    await until(
      async () => (await run.app.invoke("handoff_list")).length > before,
      "the handover to be kept",
      // The card is there at once. This comes when the service has started, the first time slowly.
      90_000,
    );
    return last();
  }

  await step("a build from Browse starts in the service, with a project made for it", async () => {
    await b.start();
    assert.equal(await run.app.invoke("t3_here"), true);
    await run.app.openSample();
    await ui.layout("Browse").click();
    await ui.showConversation();
    await ui.newConversation();
    await ui.say("When is low water?");
    await ui.lastRun((await run.app.invoke("workspace_list"))[0].id);
    const from = Date.now();
    const words =
      "build me a herb checklist app from this conversation, ask to run something, then write herbs.md";
    const item = await hand(words, async (sheet) => {
      await sheet.getByText("Show exactly what will be sent").click();
      assert.match(await sheet.locator(".ho-exact pre").innerText(), /gives no instructions/);
      await run.shot("what goes along");
    });
    console.log(`the service and the build took ${Date.now() - from} ms`);
    assert.equal(item.threadId, null);
    const thread = await b.thread(item.detail.serviceId);
    assert.equal(thread.workspaceId, item.workspaceId);
  });

  await step("its card says that it asks, and leads to the conversation", async () => {
    const item = await last();
    await b.thread(item.detail.serviceId, (one) => one.state === "permission");
    await until(async () => (await last()).detail.needs === "answer", "the card to say it asks");
    await run.shot("the card asks");
    assert.equal(existsSync(join(await folder(item), "herbs.md")), false);
    await ui.button("Open in Build", card()).click();
    const build = await b.page();
    await build
      .getByRole("button", { name: /^(Allow|Approve)/ })
      .first()
      .waitFor();
    assert.match(build.url(), new RegExp(item.detail.serviceId));
    await run.shot("in Build");
  });

  await step("once it is allowed there it builds, and the card says it is done", async () => {
    const item = await last();
    const build = await b.page();
    await build
      .getByRole("button", { name: /^(Allow|Approve)/ })
      .first()
      .click();
    await b.thread(item.detail.serviceId, (one) => one.state === "done");
    assert.equal(existsSync(join(await folder(item), "herbs.md")), true);
    assert.equal(b.agent("prompt").length, 1);
    await run.app.invoke("t3_threads");
    await run.shot("built");
    await until(async () => (await last()).state === "done", "the card to say it is done");
  });

  await step("Build beside Ask starts one there too, and never in the earlier Build", async () => {
    const build = await b.page();
    await build.getByRole("radio", { name: "Browse" }).click();
    await ui.showConversation();
    const before = (await run.app.invoke("handoff_list")).length;
    const told = b.agent("prompt").length;
    await ui.composer().getByRole("radio", { name: "Build", exact: true }).click();
    await ui.composer().getByRole("textbox").fill("write mint.md");
    await line().getByText("Send starts a build").waitFor();
    assert.equal(
      await ui
        .composer()
        .getByRole("button", { name: /^Permissions/ })
        .count(),
      0,
    );
    await run.shot("Build beside Ask");
    await ui.composer().getByRole("button", { name: "Send", exact: true }).click();
    await until(
      async () => (await run.app.invoke("handoff_list")).length > before,
      "the handover to be kept",
      60_000,
    );
    const item = await last();
    await b.thread(item.detail.serviceId, (one) => one.state === "done");
    assert.equal(b.agent("prompt").length, told + 1);
    assert.equal(existsSync(join(await folder(item), "mint.md")), true);
    assert.equal(await ui.composer().getByRole("radio", { name: "Ask" }).isChecked(), true);
    await ui.layout("Build").click();
  });

  await step("Stop on the card stops the agent", async () => {
    const build = await b.page();
    await build.getByRole("radio", { name: "Browse" }).click();
    await ui.showConversation();
    const item = await hand("build me a tide clock and hold");
    await b.thread(item.detail.serviceId, (one) => one.state === "working");
    await until(() => b.agent("prompt").length === 3, "the agent to have it");
    await ui.button("Stop", card()).click();
    await until(() => b.agent("stopped").length === 1, "the agent to be stopped");
    await until(async () => (await last()).state === "stopped", "the card to say so");
    await b.thread(item.detail.serviceId, (one) => one.state === "idle");
    await run.shot("stopped");
  });
});

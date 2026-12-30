// Assistants in Build: the ones on this PC are there by themselves, one that is not signed in there
// says so with a way to do it, and never does another one take its place. It needs the service
// (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { pathWithoutAgents, until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

/** Programs that stand for Grok, which is signed in, and Gemini, which is not. Both speak the open protocol. */
function programs(root) {
  const folder = join(root, "programs");
  mkdirSync(folder);
  const acp = join(import.meta.dirname, "simulated-acp-agent.mjs");
  const script = join(folder, "stand-in.mjs");
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
const [name, ...args] = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, "asked.txt"))}, [name, ...args].join(" ") + "\\n");
if (args[0] === "--version") console.log(name + " 1.0.0");
else if (args[0] === "models" && name === "grok")
  console.log("You are logged in with grok.com.\\n\\nAvailable models:\\n  * grok-4.7 (default)");
else if (args[0] === "models") console.log("gemini-4-neon-high\\tGemini Neon (High)");
else if (args.join(" ") === "acp --stdio") {
  const { createInterface } = await import("node:readline");
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line);
    if (id === undefined) continue;
    const authMethods = [{ id: "oauth-personal", name: "Continue with Google" }];
    const said =
      method === "initialize"
        ? { result: { protocolVersion: 1, agentCapabilities: {}, authMethods } }
        : { error: { code: -32000, message: "Authentication required" } };
    console.log(JSON.stringify({ jsonrpc: "2.0", id, ...said }));
  }
}
else if (args[0] === "agent" && args[1] === "stdio") {
  process.argv.splice(2);
  await import(${JSON.stringify(`file:///${acp.replaceAll("\\", "/")}`)});
}
`,
  );
  for (const name of ["grok", "agy"]) {
    const line = `@"${process.execPath}" "${script}" ${name} %*\r\n`;
    writeFileSync(join(folder, `${name}.cmd`), line);
  }
  const simulated = join(import.meta.dirname, "simulated-claude-cli");
  return [folder, simulated, pathWithoutAgents()].join(delimiter);
}

part("t3-ready", async ({ run, ui, step }) => {
  const b = build(run);
  const Path = programs(run.root);
  const settingsOf = () =>
    JSON.parse(readFileSync(join(run.data, "build/userdata/settings.json"), "utf8"));
  const asked = () => readFileSync(join(run.root, "asked.txt"), "utf8").split("\n");
  let project;
  const start = (provider, message, more = {}) =>
    run.app.invoke("t3_start", {
      ...{ workspaceId: project.id, title: null, message, attachments: [] },
      ...{ model: { provider, model: null }, permissions: "full", place: "project", ...more },
    });

  await step("those on this PC are in Build by themselves, and Grok takes a message", async () => {
    await b.start({ env: { Path } });
    await run.app.openSample();
    project = (await run.app.invoke("workspace_list")).find((one) => one.path);
    const id = await start("grok", "write grok.md");
    await b.thread(id, (one) => one.state === "done");
    assert.ok(existsSync(join(project.path, "grok.md")));
    const { gemini, grok } = settingsOf().providerInstances;
    assert.deepEqual(gemini.config.commandArgs.slice(-2), ["acp", "--stdio"]);
    // It is a batch file, as an install with npm leaves it.
    assert.match(grok.config.commandArgs[2], /grok\.cmd$/);
    // Words that are no command of theirs would be a first message to them.
    assert.ok(!asked().some((line) => /^(grok|agy) auth/.test(line)), asked().join());
  });

  await step("one that is not ready says so, and no other takes its place", async () => {
    const before = (await b.threads()).length;
    await assert.rejects(start("gemini", "write no.md"), (error) => {
      console.log(error.message);
      assert.match(error.message, /assistant_not_ready/);
      assert.match(error.message, /Gemini .*Build/);
      return true;
    });
    await assert.rejects(start("kimi", "write no.md"), /Kimi Code isn't set up in Build/);
    assert.equal((await b.threads()).length, before);
    assert.equal(existsSync(join(project.path, "no.md")), false);
  });

  for (const theme of ["light", "dark"]) {
    await step(`from Browse the message stays, and a button leads to it (${theme})`, async () => {
      const now = await run.app.invoke("settings_load");
      const ai = { ...now.ai, askProvider: "gemini", buildProvider: "gemini" };
      await run.app.invoke("settings_save", { settings: { ...now, ai, theme } });
      await run.app.ui.reload();
      await run.app.ui
        .getByRole("button", { name: `Resume ${project.name}`, exact: true })
        .click({ timeout: 60_000 });
      // After a start Nagi looks at each assistant first, and the interface knows them only then.
      const { length } = await run.app.invoke("agent_providers");
      assert.ok(length > 0);
      // Build itself is there after the second start, with the modes in its own page.
      if (theme === "light") await ui.layout("Browse").click();
      else await (await b.page()).getByRole("radio", { name: "Browse" }).click();
      await ui.showConversation();
      await ui.newConversation();
      const words = "build me a page about herbs";
      await ui.box().fill(words);
      // Sent as it stands, the way to it is beside the reason and stays there.
      await ui.composer().getByRole("button", { name: "Send", exact: true }).click();
      const said = ui.page().locator(".cv-notice").filter({ hasText: "sign in once for Build" });
      await said.getByRole("button", { name: "Open in Build" }).waitFor({ timeout: 90_000 });
      assert.equal(await ui.box().inputValue(), words);
      await run.shot(`not ready beside the message ${theme}`);
      const line = ui.composer().getByRole("group", { name: "What Send does" });
      await line.getByRole("button", { name: "See what goes along" }).click();
      const sheet = ui.page().getByRole("dialog", { name: "Start a build" });
      await sheet.getByRole("button", { name: "Start building" }).click();
      const open = sheet.getByRole("button", { name: "Open in Build", exact: true });
      await open.waitFor({ timeout: 90_000 });
      await run.shot(`not ready ${theme}`);
      await until(async () => (await ui.box().inputValue()) === words, "the message to be back");
      await open.click();
      const page = await b.shown();
      await until(() => /settings\/providers.*gemini/.test(page.url()), "its settings");
      await page.getByRole("heading", { name: "Gemini" }).first().waitFor();
      await run.shot(`its place in Build ${theme}`);
      await page.goBack().catch(() => {});
    });
  }

  await step("a new conversation follows Nagi's settings", async () => {
    const now = await run.app.invoke("settings_load");
    const ai = { ...now.ai, buildProvider: "grok", approvals: "all" };
    await run.app.invoke("settings_save", { settings: { ...now, ai } });
    await run.app.ui.reload();
    await run.app.ui
      .getByRole("button", { name: `Resume ${project.name}`, exact: true })
      .click({ timeout: 60_000 });
    await run.app.invoke("t3_go", { workspaceId: project.id });
    const page = await b.shown();
    await page.getByText("Supervised").first().waitFor();
    await run.shot("a new conversation");
    // Each assistant is in a list of its own, beside the models of the one that is chosen.
    await page.locator("[data-chat-provider-model-picker]").first().click();
    await run.shot("the assistants to choose from");
  });

  await step("one that was taken out stays out", async () => {
    await run.app.close();
    const settings = settingsOf();
    delete settings.providerInstances.grok;
    writeFileSync(join(run.data, "build/userdata/settings.json"), JSON.stringify(settings));
    await b.start({ env: { Path } });
    await run.app.invoke("t3_ensure");
    await assert.rejects(start("grok", "write again.md"), /Grok isn't set up in Build/);
    assert.equal(settingsOf().providerInstances.grok, undefined);
  });
});

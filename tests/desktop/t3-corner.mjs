// What a build asks while the person is elsewhere is answered from the card in the corner, and a
// search on the web waits there too where a conversation asks. It needs the service
// (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("t3-corner", async ({ run, step }) => {
  const b = build(run);
  let project;
  const card = () => run.app.ui.getByRole("dialog", { name: "A build needs you" });
  const button = (name) => card().getByRole("button", { name, exact: true });
  const start = (message, permissions = "ask") =>
    run.app.invoke("t3_start", {
      ...{ workspaceId: project.id, title: null, message, attachments: [], model: null },
      ...{ permissions, place: "project" },
    });
  const asked = (id) => b.thread(id, (one) => one.state === "permission", 100_000);
  const done = (id) => b.thread(id, (one) => one.state === "done", 100_000);
  const made = (name) => existsSync(join(project.path, name));
  const researches = async () =>
    (await run.app.invoke("handoff_list")).filter((one) => one.kind === "research").length;

  await step("a request is allowed from the corner, in Browse", async () => {
    await b.start();
    await run.app.openSample();
    project = (await run.app.invoke("workspace_list")).find((one) => one.path);
    const id = await start("ask first, write yes.md");
    const { asks } = await asked(id);
    assert.equal(asks.length, 1);
    await card().getByText("yes.md").first().waitFor();
    await run.shot("a request in the corner");
    // Nothing answers by itself.
    await new Promise((later) => setTimeout(later, 3_000));
    assert.equal(made("yes.md"), false);
    await button("Allow once").click();
    await done(id);
    assert.equal(made("yes.md"), true);
    await card().waitFor({ state: "detached" });
    // An answer that comes late says so.
    const late = { threadId: id, requestId: asks[0].requestId, allow: true };
    await assert.rejects(
      run.app.invoke("t3_answer", { ...late, said: null, answers: null }),
      /does not wait/,
    );
  });

  await step("and refused, with what to do instead", async () => {
    const id = await start("ask first, write no.md");
    await asked(id);
    await button("Say something else").click();
    await card().getByLabel("What it should do instead").fill("write instead.md");
    await button("Send").click();
    await until(() => made("instead.md"), "the words to arrive", 60_000);
    assert.equal(made("no.md"), false);
    await done(id);
  });

  await step("a search waits for a yes where the conversation asks", async () => {
    const before = await researches();
    const id = await start("research");
    await until(() => b.agent("tools").length > 0, "the agent to call the tool", 60_000);
    await asked(id);
    await card().getByText("wants to search the web").waitFor();
    await card().getByText("What does the sample say?").waitFor();
    await run.shot("a search waits");
    assert.equal(await researches(), before);
    await button("Don't allow").click();
    await done(id);
    assert.equal(await researches(), before);
    // Allowed, it starts.
    const second = await start("research");
    await asked(second);
    await button("Allow once").click();
    await until(async () => (await researches()) === before + 1, "the research to start");
    await done(second);
  });

  await step("and goes on at once where nothing has to be asked", async () => {
    const before = await researches();
    const calls = b.agent("called").length;
    const id = await start("research", "full");
    const { text } = await until(() => b.agent("called")[calls], "the tool to answer", 100_000);
    assert.match(text, /^Started/);
    await until(async () => (await researches()) === before + 1, "the research to start", 60_000);
    await done(id);
    assert.equal(await card().count(), 0);
  });
});

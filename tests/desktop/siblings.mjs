// The same task for two models: each builds in a worktree of its own, what they made is
// compared, one is kept, and the other is put away without losing its work.
// The assistant is SIMULATED.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

part("siblings", async ({ run, ui, step }) => {
  let project;
  let first;
  let second;
  const page = () => ui.page();
  const button = (name) => page().getByRole("button", { name, exact: true });
  const threads = () => run.app.invoke("thread_list", { workspaceId: project.id });
  const thread = async (id) => (await threads()).find((t) => t.id === id);
  const state = (id, wanted) =>
    until(async () => (await thread(id))?.state === wanted, `${wanted} in ${id}`, 60_000);
  const strip = () => page().getByRole("navigation", { name: "The same task" });
  const result = (name) => page().getByRole("region", { name, exact: true });
  const edited = (folder) =>
    readFileSync(join(folder, "index.html"), "utf8").includes("simulated-edit");
  const git = (...args) => execFileSync("git", ["-C", project.path, ...args], { encoding: "utf8" });

  await step("Shift+click gives the message to a second model", async () => {
    await run.start();
    project = await ui.openSample({ copies: false });
    await page().getByRole("radio", { name: "Build", exact: true }).first().click();
    await page()
      .getByRole("button", { name: /^Model: / })
      .click();
    await button("Opus").click();
    await button("Sonnet").click({ modifiers: ["Shift"] });
    await page().keyboard.press("Escape");
    await button("Where it works: A new worktree each").waitFor();
    await run.shot("two are chosen");
    await ui.box("Build").fill("Change the footer. [simulate: slow]");
    await ui.send().click();
    await until(() => run.agent("waiting").length === 2, "both to work at once", 60_000);
    const all = await threads();
    assert.equal(all.length, 2);
    first = all.find((t) => t.model === "opus");
    second = all.find((t) => t.model === "sonnet");
    assert.ok(first && second, JSON.stringify(all.map((t) => t.model)));
    assert.equal(first.job, second.job);
    assert.equal(first.title, second.title);
    assert.notEqual(first.place.path, second.place.path);
    for (const t of [first, second]) assert.ok(edited(t.place.path), t.place.path);
    assert.ok(!edited(project.path), "the project itself stays as it was");
    await strip().getByRole("button", { name: "Sonnet, Working" }).waitFor();
    await run.shot("both work");
  });

  await step("what they made stands side by side", async () => {
    run.open("slow");
    await state(first.id, "done");
    await state(second.id, "done");
    await button("Compare").click();
    for (const name of ["Opus", "Sonnet"]) {
      await result(name).getByText("1 file").waitFor();
      await result(name).getByText("Finished").waitFor();
    }
    await result("Sonnet").locator("summary").click();
    await result("Sonnet").getByText("SIMULATED AGENT EDIT").first().waitFor();
    await run.shot("compared");
    await page().keyboard.press("Escape");
  });

  await step("one is kept, and the other is stopped and put away", async () => {
    await strip()
      .getByRole("button", { name: /^Sonnet/ })
      .click();
    await until(async () => (await ui.thread(project.id)).thread.id === second.id, "Sonnet's");
    await ui.box("Build").fill("Go on. [simulate: question]");
    await ui.send().click();
    await until(async () => (await thread(second.id)).asks, "a second message", 30_000);
    await button("Compare").click();
    await result("Opus").getByRole("button", { name: "Use this one" }).click();
    await run.shot("one is chosen");
    const from = Date.now();
    await button("Tidy the others away").click();
    await until(async () => (await thread(second.id)).archived, "Sonnet's to be archived");
    await until(() => !existsSync(second.place.path), "its folder to go");
    assert.ok(Date.now() - from < 10_000, `tidying took ${Date.now() - from} ms`);
    assert.ok(edited(first.place.path));
    assert.equal((await thread(first.id)).job, null);
    await until(async () => (await strip().count()) === 0, "the strip to go");
    assert.match(git("show", `${second.place.branch}:index.html`), /simulated-edit/);
    assert.equal(git("status", "--porcelain").trim(), "");
    await run.shot("one is left");
  });

  await step("the one put away goes on where it was, in its folder", async () => {
    await run.app.invoke("thread_mark", { threadId: second.id, mark: "restore" });
    // Both have the same title.
    await page().locator(`[data-thread="${second.id}"]`).first().click();
    await until(async () => (await ui.thread(project.id)).thread.id === second.id, "it to open");
    await ui.box("Build").fill("Once more. [simulate: question]");
    await ui.send().click();
    await until(() => existsSync(second.place.path), "its folder to be back", 30_000);
    await until(async () => (await thread(second.id)).asks, "its answer", 30_000);
    assert.ok(edited(second.place.path));
    assert.equal(git("branch", "--list", "nagi/*").trim().split("\n").length, 2);
  });
});

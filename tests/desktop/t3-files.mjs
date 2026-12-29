// What a turn in Build did to the files: seen, kept, put back and brought in again, in a project
// without Git and in a copy of one. The conversation always stays. It needs the service
// (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

const WROTE = "Written by the simulated agent.\n";

part("t3-files", async ({ run, ui, step }) => {
  const b = build(run);
  let project;
  let path;
  let id;
  const at = (name) => join(path, name);
  const text = (name) => readFileSync(at(name), "utf8");
  const start = async (message, more = {}) => {
    const thread = await run.app.invoke("t3_start", {
      ...{ workspaceId: project.id, title: null, message, attachments: [], model: null },
      ...{ permissions: "full", place: "project" },
      ...more,
    });
    await b.thread(thread, (one) => one.state === "done");
    return thread;
  };
  const show = async (thread) => {
    await run.app.invoke("t3_go", { threadId: thread });
    const page = await b.shown();
    await until(() => page.url().includes(thread), "the conversation on screen");
    return page;
  };
  const button = (page, name) => page.getByRole("button", { name, exact: true }).first();

  const pagesAt = async (path) => (await run.app.pages()).filter((one) => one.url().endsWith(path));
  const opened = (path) => until(async () => (await pagesAt(path))[0], `a tab with ${path}`);

  await step("a project without Git shows true numbers, and stays without Git", async () => {
    await b.start();
    await run.app.openSample();
    path = run.folder("Plain", { "notes.md": "one\ntwo\n" });
    project = await run.app.invoke("workspace_open_folder", { path });
    await run.app.invoke("workspace_set_trusted", { id: project.id, trusted: true });
    await ui.layout("Build").click();
    id = await start("write notes.md and page.txt");
    const page = await show(id);
    await page.getByText("1 file changed").first().waitFor();
    assert.equal(text("notes.md"), `one\ntwo\n${WROTE}`);
    await run.shot("changed");
    await button(page, "See changes").click();
    // Files are listed folded.
    await page.getByRole("button", { name: "Expand notes.md" }).click();
    await page.getByText(WROTE.trim()).first().waitFor();
    assert.equal(await page.getByText("not a git repository").count(), 0);
    await run.shot("the changes");
    assert.deepEqual(readdirSync(path), ["notes.md"]);
  });

  await step("Undo files puts them back and keeps the conversation", async () => {
    const page = await b.shown();
    await button(page, "Undo files").click();
    await page.getByText("1 file is back as it was").waitFor();
    assert.equal(text("notes.md"), "one\ntwo\n");
    await page.getByText("I wrote notes.md.").first().waitFor();
    await run.shot("undone");
    await button(page, "Bring back").click();
    await until(() => text("notes.md").endsWith(WROTE), "the change to be there again");
  });

  await step("what the person changed since stays, or is left alone and named", async () => {
    const page = await b.shown();
    // Another line than the agent's: both stay right.
    writeFileSync(at("notes.md"), `ONE\ntwo\n${WROTE}`);
    await button(page, "Undo files").click();
    await until(() => text("notes.md") === "ONE\ntwo\n", "only the agent's line to go");
    await button(page, "Bring back").click();
    await until(() => text("notes.md").endsWith(WROTE), "the agent's line to be back");
    // The very line of the agent's: it is the person's now.
    writeFileSync(at("notes.md"), "ONE\ntwo\nMy own words.\n");
    await button(page, "Undo files").click();
    await page.getByText("notes.md was changed since, so it stays as it is.").first().waitFor();
    assert.equal(text("notes.md"), "ONE\ntwo\nMy own words.\n");
    await run.shot("changed since");
  });

  await step("Keep takes the bar away, also after Build is loaded again", async () => {
    const page = await b.shown();
    await button(page, "Keep").click();
    await page.getByText("1 file changed").waitFor({ state: "detached" });
    await page.reload();
    await page.getByText("I wrote notes.md.").first().waitFor();
    await new Promise((later) => setTimeout(later, 1_500));
    assert.equal(await button(page, "Keep").count(), 0);
  });

  await step("Open page shows the page that was made, and what a later turn changed", async () => {
    const herbs = await start("write garden/herbs.html");
    const page = await show(herbs);
    // The card in Browse is told as well.
    await b.thread(herbs, (one) => one.page === "garden/herbs.html");
    await run.shot("a page was made");
    await button(page, "Open page").click();
    const tab = await opened("/garden/herbs.html");
    await tab.getByRole("heading", { name: "Herbs" }).waitFor();
    assert.equal(await tab.getByRole("checkbox").count(), 3);
    await tab.getByLabel("Mint").check();
    await tab.getByText("1 of 3 watered").waitFor();
    await run.shot("the page in a tab");
    await run.app.invoke("t3_add", {
      ...{ threadId: herbs, message: "write garden/herbs.html", attachments: [] },
    });
    // The tab that is open shows it by itself.
    await until(async () => (await tab.getByRole("checkbox").count()) === 4, "the fourth herb");
    await b.thread(herbs, (one) => one.state === "done");
    await ui.layout("Build").click();
    await button(await b.shown(), "Open page").click();
    await until(async () => (await tab.getByText("0 of 4 watered").count()) === 1, "the same tab");
    assert.equal((await pagesAt("/garden/herbs.html")).length, 1);
    // Neither a way out of the project nor another conversation's folder is an address.
    for (const path of ["../secret.html", "C:/Windows/win.ini", "https://example.com/"]) {
      await assert.rejects(run.app.invoke("t3_page", { threadId: herbs, path }), /this project/);
    }
  });

  await step("a copy of a project is added to it, or not", async () => {
    // Without Git there is no copy, and it says so.
    await assert.rejects(start("write x.md", { place: "worktree" }), /has no Git/);
    path = run.folder("Kept", { "read.me": "one\n" });
    const git = (...args) => execFileSync("git", args, { cwd: path, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    git(...who, "-c", "commit.gpgsign=false", "commit", "-qm", "One");
    project = await run.app.invoke("workspace_open_folder", { path });
    await run.app.invoke("workspace_set_trusted", { id: project.id, trusted: true });
    const added = await start("write copied.md", { place: "worktree" });
    assert.equal(existsSync(at("copied.md")), false);
    const page = await show(added);
    await page.getByText("1 file changed in a copy of the project").waitFor();
    await run.shot("in a copy");
    // Its page comes from the copy, which the project does not have yet.
    const paged = await start("write in-a-copy.html", { place: "worktree" });
    await button(await show(paged), "Open page").click();
    await (await opened("/in-a-copy.html")).getByRole("heading", { name: "Herbs" }).waitFor();
    assert.equal(existsSync(at("in-a-copy.html")), false);
    await ui.layout("Build").click();
    await show(added);
    await button(page, "Add to project").click();
    await page.getByText("1 file added to the project").waitFor();
    assert.equal(text("copied.md"), WROTE);
    await button(page, "Take out again").click();
    await until(() => !existsSync(at("copied.md")), "the file to go again");
    await button(page, "Discard").click();
    await button(page, "Add to project").waitFor({ state: "detached" });
    assert.equal(existsSync(at("copied.md")), false);
  });
});

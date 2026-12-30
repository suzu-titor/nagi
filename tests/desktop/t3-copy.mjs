// A build in a copy of a project: seen, added to it, taken out again and discarded, and its page. It
// needs the service (`vendor/t3code/build.mjs`), or its folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

const WROTE = "Written by the simulated agent.\n";

part("t3-copy", async ({ run, ui, step }) => {
  const b = build(run);
  let project;
  let path;
  let _id;
  const at = (name) => join(path, name);
  // Git writes line ends the way it is set up on this PC.
  const text = (name) => readFileSync(at(name), "utf8").replaceAll("\r\n", "\n");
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

  await step("a copy of a project is added to it, or not", async () => {
    await b.start();
    await run.app.openSample();
    const plain = run.folder("Plain", { "notes.md": "one\n" });
    project = await run.app.invoke("workspace_open_folder", { path: plain });
    await run.app.invoke("workspace_set_trusted", { id: project.id, trusted: true });
    await ui.layout("Build").click();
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

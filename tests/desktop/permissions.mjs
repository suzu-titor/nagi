// What a build may do without asking, and requests that come to the person wherever they are.
// The assistant is SIMULATED.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const TASK = "Add a line.";
const LATER = `${TASK} [simulate: ask later]`;
const COMMAND = "echo simulated-agent-permission-check";
const PAGE = `<!doctype html><title>A page that goes on</title>
<body style="margin:0;background:#cfe3d4"><input style="margin:80px" aria-label="words">
<script>let n = 0; const go = () => { window.frames_ = ++n; requestAnimationFrame(go) }; go();
addEventListener("pointerdown", () => { window.pressed = (window.pressed ?? 0) + 1 })</script>`;

part("permissions", async ({ run, ui, step }) => {
  let project;
  const page = () => ui.page();
  const site = createServer((_, res) => {
    res.setHeader("content-type", "text/html");
    res.end(PAGE);
  });
  await new Promise((done) => site.listen(0, "127.0.0.1", done));
  site.unref();
  const url = `http://127.0.0.1:${site.address().port}/`;

  const picker = (now) => page().getByRole("button", { name: `Permissions: ${now}`, exact: true });
  const allowed = async (from, to) => {
    await picker(from).click();
    const sheet = page().getByRole("dialog", { name: "Permissions" });
    await sheet.getByRole("radio", { name: to }).click();
    await run.shot(to);
    await page().keyboard.press("Escape");
    await picker(to).waitFor();
  };
  const corner = () => page().getByRole("dialog", { name: "A build needs you" });
  const decisions = () => run.agent("decision");
  /** Counts the sounds instead of listening for them. */
  const listen = () =>
    page().evaluate(() => {
      const Real = window.AudioContext;
      window.sounds = 0;
      window.AudioContext = class extends Real {
        constructor() {
          super();
          window.sounds += 1;
        }
      };
    });
  /** From Build, where there is no address to type a command from. */
  const fresh = async () => {
    await ui.box("Build").focus();
    await page().keyboard.press("Control+k");
    await page().keyboard.type("new conversation");
    await page().keyboard.press("Enter");
    await page()
      .getByRole("heading", { name: /^What should we build in/ })
      .waitFor();
  };
  /** Starts a build and goes to Browse before it asks. */
  const askedInBrowse = async () => {
    rmSync(join(run.root, "gate-later"), { force: true });
    const before = run.agent("waiting").length;
    await ui.layout("Build").click();
    await fresh();
    await ui.say(LATER, "Build");
    await until(() => run.agent("waiting").length > before, "the assistant to work", 30_000);
    await ui.layout("Browse").click();
    const web = await ui.go(url);
    await web.evaluate(() => document.querySelector("input").focus());
    run.open("later");
    await corner().waitFor({ timeout: 30_000 });
    return web;
  };

  try {
    await step("the start: files change freely, commands are asked about", async () => {
      await run.start();
      project = await ui.openSample();
      await listen();
      await ui.layout("Build").click();
      await ui.box("Build").waitFor();
      await picker("Ask before commands").waitFor();
      await ui.say(TASK, "Build");
      await ui.yes(ui.ask()).waitFor({ timeout: 30_000 });
      await sleep(400);
      assert.equal(await corner().count(), 0, "it asks in its conversation, which is in sight");
      await ui.yes().click();
      await ui.lastRun(project.id);
      assert.equal(decisions().at(-1).behavior, "allow");
    });

    await step("in Browse a request comes to the corner, over a page that goes on", async () => {
      // With Nagi behind another window, the request before this one was heard as well.
      const heard = await page().evaluate(() => window.sounds);
      const web = await askedInBrowse();
      assert.ok(await corner().getByText(COMMAND).isVisible());
      assert.equal(await page().evaluate(() => window.sounds), heard + 1);
      await sleep(600);
      await run.shot("in the corner");
      const drawn = () => web.evaluate(() => window.frames_);
      const before = await drawn();
      await until(async () => (await drawn()) > before + 5, "the page to go on being drawn");
      assert.equal(await web.evaluate(() => document.visibilityState), "visible");
      assert.equal(
        await page().evaluate(() => document.querySelectorAll(".browser-pane img").length),
        0,
        "the page was replaced by a picture",
      );
      assert.equal(await web.evaluate(() => document.activeElement.tagName), "INPUT");
      await corner().getByRole("button", { name: "Allow once" }).click();
      await corner().waitFor({ state: "detached" });
      await until(() => decisions().length === 2, "the answer");
      assert.equal(decisions().at(-1).behavior, "allow");
      await run.shot("the page is whole again");
    });

    await step("it can be told something else", async () => {
      await askedInBrowse();
      await corner().getByRole("button", { name: "Say something else" }).click();
      await page().keyboard.type("Use the ferry times instead.");
      await run.shot("something else");
      await page().keyboard.press("Enter");
      await corner().waitFor({ state: "detached" });
      await until(() => decisions().length === 3, "the answer");
      const { behavior, message } = decisions().at(-1);
      assert.equal(behavior, "deny");
      assert.match(message, /Use the ferry times instead\./);
      await ui.layout("Build").click();
      await ui.lastRun(project.id);
      await page()
        .getByRole("button", { name: /^Worked for/ })
        .click();
      await page().getByText("You didn't allow 1 request").click();
      await page().getByText("You said: Use the ferry times instead.").waitFor();
    });

    await step("put off, it stays in the list of what goes on", async () => {
      await askedInBrowse();
      await corner().getByRole("button", { name: "Answer later" }).click();
      await corner().waitFor({ state: "detached" });
      await page().getByRole("button", { name: "In the background: 1 needs you" }).click();
      const list = page().getByRole("dialog", { name: "In the background" });
      await list.getByRole("button", { name: "Don't allow" }).click();
      await until(() => decisions().length === 4, "the answer");
      assert.equal(decisions().at(-1).behavior, "deny");
      await page().keyboard.press("Escape");
    });

    await step("on autopilot nothing is asked, and the changes still wait", async () => {
      await ui.layout("Build").click();
      await fresh();
      await ui.mode("Build");
      await allowed("Ask before commands", "Full autopilot");
      await ui.say(TASK, "Build");
      const done = await ui.lastRun(project.id);
      assert.deepEqual([done.approvals, done.permission, done.review], [[], "auto", "open"]);
      assert.equal(decisions().at(-1).behavior, "allow");
      // Only this conversation has it.
      await fresh();
      await ui.mode("Build");
      await picker("Ask before commands").waitFor();
    });

    await step("a build at work can be let go on alone", async () => {
      await askedInBrowse();
      await corner().getByRole("button", { name: "Allow everything in this build" }).click();
      await corner().waitFor({ state: "detached" });
      await until(() => decisions().length === 6, "the answer");
      assert.equal(decisions().at(-1).behavior, "allow");
      await ui.layout("Build").click();
      const done = await ui.lastRun(project.id);
      assert.equal(done.permission, "auto");
    });

    await step("the sound and the corner can be turned off", async () => {
      await ui.setSwitch("AI and agents", "Show requests wherever you are", false);
      await ui.setSwitch("AI and agents", "Play a sound when a build needs you", false);
      await ui.closeSettings();
      const before = await page().evaluate(() => window.sounds);
      rmSync(join(run.root, "gate-later"), { force: true });
      const waits = run.agent("waiting").length;
      await fresh();
      await ui.say(LATER, "Build");
      await until(() => run.agent("waiting").length > waits, "the assistant to work", 30_000);
      await ui.layout("Browse").click();
      run.open("later");
      await page().getByRole("button", { name: "In the background: 1 needs you" }).waitFor();
      await sleep(500);
      assert.equal(await corner().count(), 0);
      assert.equal(await page().evaluate(() => window.sounds), before);
    });
    noProblems(run);
  } finally {
    site.close();
  }
});

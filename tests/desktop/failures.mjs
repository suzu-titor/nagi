// What goes wrong around the assistant: no network, no agent installed, refused
// addresses and a damaged database. Failed runs are in restart.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { sleep, until } from "./app.mjs";
import { site, steps, suite } from "./suite.mjs";
import { screen } from "./ui.mjs";

test("failure paths", { timeout: 420_000 }, async (t) => {
  const run = suite("failures");
  const docs = await site();
  t.after(async () => {
    docs.close();
    await run.cleanup();
  });
  const step = steps(t, run);
  let mode = "";
  const scenario = async (name, work) => {
    let passed = false;
    await step(name, async () => {
      await work();
      passed = true;
    });
    // The next scenario starts from a fresh app rather than a confused one.
    if (!passed && run.app) await run.kill().catch(() => {});
  };

  const ui = () => run.app.ui;
  const button = (name) => ui().getByRole("button", { name, exact: true });
  const view = screen(run);
  /** The app, with the sample project open. Restarted only when needed. */
  const inProject = async ({ agent = true } = {}) => {
    const wanted = String(agent);
    if (!run.app || mode !== wanted) {
      await run.start({ agent });
      mode = wanted;
    }
    if (await ui().locator(".gr").isVisible()) {
      const [project] = await run.app.invoke("workspace_list");
      await button(project ? `Resume ${project.name}` : "Try a sample project").click();
      await ui().waitForSelector(".sh");
    }
    return (await run.app.invoke("workspace_list"))[0];
  };
  await scenario("starts offline and opens a project", async () => {
    const project = await inProject({ agent: false });
    assert.equal(project.name, "Harbour tides");
  });

  await scenario("an unreachable site says so, and the tab recovers", async () => {
    await inProject({ agent: false });
    // A real, reserved site: it fails only because these tests are offline.
    await ui().locator("#nagi-address").fill("https://example.com/");
    await ui().keyboard.press("Enter");
    const alert = ui().locator(".browser-pane [role=alert]");
    await alert.waitFor({ timeout: 30_000 });
    assert.ok((await alert.innerText()).length > 10);
    await run.shot("unreachable");
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.guide, "the local page");
    await alert.waitFor({ state: "detached" });
  });

  await scenario("a site that asks for a password is not called broken", async () => {
    await inProject({ agent: false });
    const alert = ui().locator(".browser-pane [role=alert]");
    await ui().locator("#nagi-address").fill(docs.locked);
    await ui().keyboard.press("Enter");
    await until(() => docs.asked.includes("/locked"), "the site to be asked");
    await sleep(1500);
    assert.equal(await alert.count(), 0, await alert.allInnerTexts().then(String));
    // Leaving the page takes its password prompt away.
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await run.app.page((p) => p.url() === docs.guide, "the local page");
  });

  await scenario("a page keeps its place when its tab or Nagi closes", async () => {
    await inProject({ agent: false });
    const guide = () => run.app.page((p) => p.url() === docs.guide, "the page");
    const place = (y) =>
      until(async () => (await (await guide()).evaluate(() => scrollY)) === y, `the page at ${y}`);
    await ui().locator("#nagi-address").fill(docs.guide);
    await ui().keyboard.press("Enter");
    await until(async () => {
      await (await guide()).evaluate(() => scrollTo(0, 900));
      return (await guide()).evaluate(() => document.readyState === "complete" && scrollY === 900);
    }, "the page to load");
    await ui().locator("#nagi-address").focus();
    await ui().keyboard.press("Control+w");
    await until(async () => (await run.app.pages()).every((p) => p.url() !== docs.guide), "closed");
    await ui().keyboard.press("Control+Shift+t");
    await place(900);
    await (await guide()).evaluate(() => scrollTo(0, 1500));
    assert.equal(await run.close(), 0);
    await inProject({ agent: false });
    await place(1500);
  });

  await scenario("a file address is refused", async () => {
    await inProject({ agent: false });
    const file = join(run.root, "private.txt");
    writeFileSync(file, "Synthetic private text.");
    await ui().locator("#nagi-address").fill(pathToFileURL(file).href);
    await ui().keyboard.press("Enter");
    await ui().locator(".ui-toast").filter({ hasText: "http or https" }).waitFor();
    await sleep(500);
    const urls = (await run.app.pages()).map((p) => p.url());
    assert.ok(!urls.some((url) => url.startsWith("file:")), urls.join(", "));
  });

  await scenario("with no agent installed, Send is off and typing still works", async () => {
    await inProject({ agent: false });
    await view.showConversation();
    await view.composer().getByText("No provider is ready.").waitFor();
    await view.box().fill("Keep this text");
    assert.ok(await view.send().isDisabled());
    await run.shot("no agent");
  });

  await scenario("a damaged database is set aside and the app still opens", async () => {
    await inProject();
    await run.close();
    writeFileSync(join(run.data, "nagi.db"), "not a database");
    for (const file of ["nagi.db-wal", "nagi.db-shm"]) {
      rmSync(join(run.data, file), { force: true });
    }
    await run.start();
    mode = "";
    await ui().locator(".gr").waitFor();
    await ui().locator(".ui-toast").waitFor();
    await run.shot("damaged database");
    const kept = readdirSync(run.data, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== "nagi.db")
      .filter((entry) => readFileSync(join(run.data, entry.name)).includes("not a database"));
    assert.equal(kept.length, 1, "the damaged file is kept");
  });
});

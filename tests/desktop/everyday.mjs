// Everyday journeys in the real window: what a person does after opening Nagi,
// then closing it and coming back. Each check is what the window should do.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { powershell, sleep, until } from "./app.mjs";
import { part } from "./part.mjs";

async function localSite() {
  const waiting = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.endsWith(".bin")) {
      const name = url.searchParams.get("name") || "file.bin";
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${name}"`,
        "content-length": "8000",
      });
      // The rest comes when the test asks, so there is time to pause it.
      res.write(Buffer.alloc(4000, 4));
      waiting.push(() => res.end(Buffer.alloc(4000, 4)));
      return;
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (url.pathname === "/new-program") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      return res.end(`<!doctype html><title>New program</title>
        <a href="/setup.exe" download="setup.exe">Get installer</a>
        <script>onload = () => document.querySelector("a").click();</script>`);
    }
    if (url.pathname.startsWith("/later-")) {
      const name = `${url.pathname.slice(1)}.bin`;
      return res.end(`<!doctype html><title>${name}</title>
        <a href="/file.bin?name=${name}" download="${name}">Get it</a>
        <script>onload = () => document.querySelector("a").click();</script>`);
    }
    if (url.pathname === "/setup.exe") {
      res.setHeader("content-type", "application/octet-stream");
      res.end(Buffer.alloc(8000, 4));
      return;
    }
    if (url.pathname === "/ask") {
      res.end(`<!doctype html><title>asking</title><p>asking</p>
        <script>Notification.requestPermission().then((s) => { document.body.textContent = s; });</script>`);
      return;
    }
    if (url.pathname === "/app") {
      res.end("<!doctype html><title>Tide app</title><p>High water at noon</p>");
      return;
    }
    if (url.pathname === "/find") {
      res.end(`<!doctype html><title>Find me</title><p>alpha unique-needle omega</p>`);
      return;
    }
    res.end(`<!doctype html><title>Files</title>
      <a href="/file.bin?name=report.bin" download="report.bin">Get report</a>
      <a href="/setup.exe" download="setup.exe">Get installer</a>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    finishDownloads: () => {
      for (const finish of waiting.splice(0)) finish();
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

part(
  "everyday",
  async ({ run, ui, step }) => {
    const docs = await localSite();
    const page = () => ui.page();
    const downloads = join(run.root, "downloads");
    mkdirSync(downloads);
    /** Notes what Windows would be asked to show, so that a test shows nothing on the desktop. */
    const listenForWindows = () =>
      page().evaluate(() => {
        window.toldWindows = [];
        window.Notification = class {
          static permission = "granted";
          constructor(title, { body }) {
            window.toldWindows.push({ title, body });
          }
        };
      });
    const finished = async (title) => {
      const [project] = await run.app.invoke("workspace_list");
      await until(async () => {
        const list = await run.app.invoke("thread_list", { workspaceId: project.id });
        const open = await ui.thread(project.id);
        const last = open?.runs.at(-1);
        return list.length > 0 && last?.text === title && last.state === "done";
      }, `an answer to "${title}"`);
    };

    try {
      await step("tasks and a quick note survive closing at once after typing", async () => {
        await run.start({ agent: false });
        await ui.openSample();
        await page().getByRole("button", { name: "Customize new tab" }).click();
        const tray = page().getByRole("complementary", { name: "Customize new tab" });
        for (const name of ["Tasks", "Quick note"]) {
          const add = tray.getByRole("button", { name: `Add ${name}` });
          if (await add.count()) await add.click();
        }
        await tray.getByRole("button", { name: "Done" }).click();
        await page().getByRole("textbox", { name: "Add a task" }).fill("Check the tide table");
        await page().getByRole("textbox", { name: "Add a task" }).press("Enter");
        await page()
          .getByRole("textbox", { name: "Note", exact: true })
          .fill("Written just before close");
        assert.equal(await run.close(), 0);
        await run.start({ agent: false });
        const resume = page().getByRole("button", { name: /^Resume/ });
        if (await resume.count()) await resume.click();
        await page().waitForSelector(".sh");
        if (!(await page().getByRole("textbox", { name: "Add a task" }).count())) {
          await page().keyboard.press("Control+t");
        }
        await page().getByText("Check the tide table").waitFor();
        assert.equal(
          await page().getByRole("textbox", { name: "Note", exact: true }).inputValue(),
          "Written just before close",
        );
      });

      await step("a download is listed in the window, with pause and cancel", async () => {
        if (!run.app) await run.start({ agent: false });
        if (!(await page().locator(".sh").count())) await ui.openSample();
        const settings = await run.app.invoke("settings_load");
        settings.general = { ...settings.general, downloads, askWhereToSave: false };
        await run.app.invoke("settings_save", { settings });
        const web = await ui.go(`${docs.origin}/`);
        // The test driver catches downloads itself unless it is told to leave them alone.
        const session = await web.context().browser().newBrowserCDPSession();
        await session.send("Browser.setDownloadBehavior", { behavior: "default" });
        await web.getByRole("link", { name: "Get report" }).click();
        await until(
          async () =>
            (await run.app.invoke("downloads_list")).some((d) => d.fileName === "report.bin"),
          "the download to be recorded",
        );
        await page()
          .getByRole("button", { name: /^Downloads/ })
          .click();
        await page().getByText("report.bin").first().waitFor({ timeout: 4_000 });
        await page()
          .getByRole("button", { name: /pause|cancel/i })
          .first()
          .waitFor({ timeout: 4_000 });
        docs.finishDownloads();
        await until(
          async () => (await run.app.invoke("downloads_list"))[0]?.state === "completed",
          "the download to finish",
        );
        await page().keyboard.press("Escape");
      });

      await step(
        "a program from a site that is new finishes and is marked as from the web",
        async () => {
          // The driver's own way with downloads now and then keeps one from ever ending, so it
          // lets go of the pages, and the page presses the link itself.
          await (await run.app.pages())[0].context().browser().close();
          await ui.address().fill(`${docs.origin}/new-program`);
          await ui.address().press("Enter");
          const last = async () => (await run.app.invoke("downloads_list"))[0];
          await until(
            async () =>
              (await last())?.fileName === "setup.exe" && (await last()).state === "completed",
            "the program to finish downloading",
          );
          const mark = readFileSync(`${(await last()).path}:Zone.Identifier`, "utf8");
          assert.match(mark, /ZoneId=3/);
        },
      );

      await step("a download goes on when the tab it came from is closed", async () => {
        const last = async () => (await run.app.invoke("downloads_list"))[0];
        /** In a tab of its own, with half of the file here. The driver holds no page by now. */
        const begin = async (name) => {
          await page().keyboard.press("Control+t");
          await sleep(500);
          await ui.address().fill(`${docs.origin}/${name}`);
          await ui.address().press("Enter");
          await until(async () => (await last())?.fileName === `${name}.bin`, `${name} to begin`);
          await page().locator(`[data-tab][title="${name}.bin"]`).waitFor();
        };
        const closeTab = async (name) => {
          await page().locator(`[data-tab][title="${name}.bin"]`).click({ button: "middle" });
          await page().locator(`[data-tab][title="${name}.bin"]`).waitFor({ state: "detached" });
          // WebView2 takes a moment to end a page, and would take the download along.
          await sleep(1_500);
        };
        await begin("later-one");
        await closeTab("later-one");
        assert.equal((await last()).state, "in_progress");
        await run.app.invoke("download_pause", { id: (await last()).id });
        await until(async () => (await last()).state === "paused", "the download to pause");
        await run.app.invoke("download_resume", { id: (await last()).id });
        await until(async () => {
          docs.finishDownloads();
          return (await last()).state !== "in_progress";
        }, "the download to end");
        // This site cannot send the rest again, so going on may begin anew or fail, but it answers.
        console.log(`   paused without its tab: ${(await last()).state}`);

        await begin("later-two");
        await closeTab("later-two");
        docs.finishDownloads();
        await until(async () => (await last()).state === "completed", "the file without its tab");
        assert.equal(readFileSync((await last()).path).length, 8000);

        // Opened again meanwhile, the tab is the same page, and stays after the download.
        await begin("later-three");
        await closeTab("later-three");
        await page().keyboard.press("Control+Shift+t");
        await page().locator('[data-tab][title="later-three.bin"]').waitFor();
        await sleep(1_000);
        docs.finishDownloads();
        await until(
          async () => (await last()).state === "completed",
          "the file of a tab that is back",
        );
        await sleep(1_000);
        await run.shot("back-after-download");

        await begin("later-four");
        await closeTab("later-four");
        await run.app.invoke("download_cancel", { id: (await last()).id });
        await until(
          async () => (await last()).state === "cancelled",
          "the download to be cancelled",
        );
        docs.finishDownloads();
        // Nothing stays behind: only tabs that are open have a page.
        await until(async () => {
          const open = (await run.app.pages()).map((p) => p.url());
          return !open.some((url) => /later-(one|two|four)/.test(url));
        }, "the pages of closed tabs to go");
      });

      await step("a site asking to notify is given Allow and Deny", async () => {
        if (!run.app) await run.start({ agent: false });
        await ui.go(`${docs.origin}/ask`);
        await page().getByRole("button", { name: /allow/i }).waitFor({ timeout: 4_000 });
        await page()
          .getByRole("button", { name: /deny|block|don't allow|do not allow/i })
          .waitFor({ timeout: 4_000 });
      });

      await step("Ctrl+F finds words on the open page", async () => {
        if (!run.app) await run.start({ agent: false });
        const web = await ui.go(`${docs.origin}/find`);
        await page().locator('[data-tab][title="Find me"]').waitFor();
        await web.locator("body").click();
        await page().keyboard.press("Control+f");
        await page().getByRole("textbox", { name: /find/i }).waitFor({ timeout: 4_000 });
        await page().getByRole("textbox", { name: /find/i }).fill("unique-needle");
        await page()
          .getByText(/1 of 1|1\/1/)
          .waitFor({ timeout: 4_000 });
      });

      await step("a conversation that finishes in the background shows a notice", async () => {
        await run.start({ agent: true });
        const resume = page().getByRole("button", { name: /^Resume/ });
        if (await resume.count()) await resume.click();
        await until(
          async () =>
            (await page()
              .locator(".sh")
              .isVisible()
              .catch(() => false)) ||
            (await page().getByRole("button", { name: "Try a sample project" }).count()),
          "the project or the start screen",
        );
        if (await page().getByRole("button", { name: "Try a sample project" }).count()) {
          await ui.openSample();
        }
        const [project] = await run.app.invoke("workspace_list");
        assert.equal(await page().evaluate(() => Notification.requestPermission()), "granted");
        await listenForWindows();
        await ui.showConversation();
        await ui.say("[simulate: slow] What is a sill?");
        await sleep(800);
        await ui.layout("Browse").click();
        const closeAsk = page().getByRole("button", { name: "Close Ask Nagi" });
        if (await closeAsk.count()) await closeAsk.click();
        // Behind other windows, so that Windows is told as well.
        await run.app.invoke("frame_action", { action: "minimize" });
        await until(async () => !(await run.app.invoke("frame_state")).focused, "it to be away");
        run.open("slow");
        await until(async () => {
          const list = await run.app.invoke("thread_list", { workspaceId: project.id });
          return list.some((t) => t.state === "done" || t.unread);
        }, "the conversation to finish");
        const toast = page().locator(".ui-toast");
        await toast.waitFor({ timeout: 4_000 });
        assert.match(await toast.innerText(), /^Finished: /);
        // Windows is told too, and the notice stays until someone is there to read it.
        const told = await page().evaluate(() => window.toldWindows);
        assert.equal(told.length, 1);
        assert.match(told[0].body, /^Finished: /);
        await sleep(10_000);
        await run.app.invoke("app_to_front");
        await sleep(500);
        await run.shot("notice");
        await toast.getByRole("button", { name: "Open" }).click();
        await page().getByRole("textbox", { name: "Ask a question" }).waitFor({ timeout: 4_000 });
        await ui.messages().getByText("What is a sill?").first().waitFor();
      });

      await step(
        "nothing is said about the conversation on screen, or with the switch off",
        async () => {
          await listenForWindows();
          await ui.say("What is a groyne?");
          await finished("What is a groyne?");
          await sleep(1_000);
          assert.equal(await page().locator(".ui-toast").count(), 0, "it is being looked at");
          await ui.setSwitch("AI and agents", "Tell me when a conversation finishes", false);
          await ui.closeSettings();
          await page().evaluate(() => {
            window.toldWindows = [];
          });
          await ui.say("What is a jetty?");
          await page().getByRole("button", { name: "Close Ask Nagi" }).click();
          await finished("What is a jetty?");
          await sleep(1_000);
          assert.equal(await page().locator(".ui-toast").count(), 0);
          assert.deepEqual(await page().evaluate(() => window.toldWindows), []);
        },
      );

      await step("an app in a window of its own is there again after a restart", async () => {
        const place = async (...move) => {
          const args = ["-File", join(import.meta.dirname, "window-place.ps1")];
          args.push("-ProcessId", String(run.app.pid), "-Title", "Tide app", ...move.map(String));
          const said = await powershell(args);
          return said ? JSON.parse(said) : null;
        };
        if (!(await page().locator(".sh").count())) await ui.openSample();
        await page().getByRole("button", { name: "Add an app" }).click();
        await page().getByRole("textbox", { name: "Web address" }).fill(`${docs.origin}/app`);
        await page().getByRole("textbox", { name: "Web address" }).press("Enter");
        const [app] = await until(async () => {
          const { apps } = await run.app.invoke("settings_load");
          return apps.items.length && apps.items;
        }, "the app on the rail");
        await run.app.page((p) => p.url().endsWith("/app"), "the app's page");
        await run.app.invoke("apps_pop_out", { id: app.id });
        await until(place, "the app's own window");
        const left = await place("-X", 180, "-Y", 140, "-Width", 700, "-Height", 620);
        assert.deepEqual([left.x, left.y], [180, 140]);
        assert.equal(await run.close(), 0);

        await run.start({ agent: false });
        const back = await until(place, "the window to come back", 30_000);
        const { front, ...where } = back;
        const { front: _, ...before } = left;
        assert.deepEqual(where, before);
        assert.equal(front, false, "it does not take the keyboard");
        await run.shot("app window back");

        // Back in its panel, it stays there the next time.
        await run.app.invoke("apps_pop_in", { id: app.id });
        await until(async () => !(await place()), "the window to close");
        await run.start({ agent: false });
        await sleep(3_000);
        assert.equal(await place(), null);
      });
    } finally {
      docs.close();
    }
  },
  { inOrder: false },
);

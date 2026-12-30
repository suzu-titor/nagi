// A made-up password manager with 1Password's id: what its background is told about
// the page in front, and how quickly its sheet opens. No account and no internet.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";

const ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const BITWARDEN = "nngceckbapebfimnlniiiahkandclblb";
const HERE = join(import.meta.dirname, "password-keeper");

async function loginSite() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><title>${path.slice(1) || "login"}</title>
<form><input name=username autocomplete=username><input type=password autocomplete=current-password>
<button>Sign in</button></form>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, at: (name) => `${origin}/${name}`, close: () => server.close() };
}

function plant(data, id = ID) {
  const home = join(data, "extensions", id);
  mkdirSync(join(home, "0.0.1"), { recursive: true });
  cpSync(HERE, join(home, "0.0.1"), { recursive: true });
  writeFileSync(join(home, "asked"), "");
}

async function pagesBrowser(data) {
  const file = join(data, "pages", "EBWebView", "DevToolsActivePort");
  const port = await until(() => {
    try {
      return readFileSync(file, "utf8").split("\n")[0];
    } catch {
      return "";
    }
  }, "the pages' debugging port");
  return chromium.connectOverCDP(`http://127.0.0.1:${port}`);
}

part("passwords", async ({ run, ui, step }) => {
  const web = await loginSite();
  let project;
  let pages;
  const findings = [];

  const note = (label, value) => {
    findings.push({ label, value });
    console.log("SEE", label, JSON.stringify(value));
  };

  const worker = async () => {
    pages ??= await pagesBrowser(run.data);
    run.app.keep(pages);
    return until(
      () => {
        const found = pages.contexts().flatMap((context) => context.serviceWorkers());
        return found.find((one) => one.url().includes(ID));
      },
      "the keeper's background",
      30_000,
    );
  };

  const seen = async (label) => {
    const background = await worker();
    const answer = await background.evaluate(async () => {
      const short = (tabs) =>
        tabs.map((tab) => [tab.id, tab.windowId, tab.active, (tab.url || "").slice(0, 70)]);
      const ask = async (query) => short(await chrome.tabs.query(query));
      return {
        all: await ask({}),
        active: await ask({ active: true }),
        here: await ask({ active: true, currentWindow: true }),
        last: await ask({ active: true, lastFocusedWindow: true }),
        windows: await chrome.windows
          .getAll({})
          .then((list) => list.map((one) => [one.id, one.focused, one.type])),
        focused: await chrome.windows.getLastFocused().then(
          (one) => one.id,
          (error) => error.message,
        ),
      };
    });
    note(label, answer);
    return answer;
  };

  const front = (answer) => answer.here[0]?.[3] ?? "";
  const sees = (answer, path) =>
    assert.ok(front(answer).endsWith(path), `in front: ${front(answer)}, wanted ${path}`);

  const popup = async () =>
    until(
      async () =>
        (await run.app.pages()).find((page) => page.url().startsWith(`chrome-extension://${ID}/`)),
      "the keeper's sheet",
      30_000,
    );

  const openSheet = async () => {
    const from = Date.now();
    await run.app.ui.locator(".pw-button").click();
    const page = await popup();
    const shown = Date.now() - from;
    await until(
      async () =>
        (await page.evaluate(() => document.body?.textContent ?? "")).includes("Keeper ready"),
      "words in the sheet",
      20_000,
    );
    return { page, shown, usable: Date.now() - from };
  };

  const closeSheet = async () => {
    if (await run.app.ui.locator(".pw-button[aria-expanded=true]").count()) {
      await run.app.ui.locator(".pw-button").click();
      await sleep(400);
    }
  };

  const save = async (passwords) => {
    const settings = await run.app.invoke("settings_load");
    await run.app.invoke("settings_save", {
      settings: { ...settings, welcomed: true, privacy: { ...settings.privacy, passwords } },
    });
  };

  /** Whether Nagi's round corners lie on the corners of the room its sheet has. */
  const rounded = async () => {
    const seen = JSON.parse(
      execFileSync(
        "powershell",
        [
          ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
          ...["-File", join(import.meta.dirname, "frame.ps1")],
          ...["-ProcessId", String(run.app.child.pid), "-Do", "info"],
          ...["-With", Buffer.from("{}").toString("base64")],
        ],
        { encoding: "utf8", windowsHide: true },
      ),
    );
    const room = await run.app.ui.locator(".pw-room").evaluate((el) => {
      const box = el.getBoundingClientRect();
      const px = (n) => Math.round(n * devicePixelRatio);
      return [px(box.left), px(box.top), px(box.right), px(box.bottom)];
    });
    const near = (a, b) => Math.abs(a - b) <= 1;
    const [left, top, right, bottom] = room;
    return [
      seen.corners.some((c) => near(c[0], left) && near(c[1], top)),
      seen.corners.some((c) => near(c[2], right) && near(c[1], top)),
      seen.corners.some((c) => near(c[0], left) && near(c[3], bottom)),
      seen.corners.some((c) => near(c[2], right) && near(c[3], bottom)),
    ].every(Boolean);
  };

  const choose = async () => {
    plant(run.data);
    await save("onepassword");
    await run.app.ui.reload();
    await run.app.ui.waitForSelector(".gr, .sh");
    if (await run.app.ui.locator(".gr").isVisible()) await ui.openProject(project.name);
    await run.app.ui.locator(".pw-button").waitFor();
  };

  await step("the keeper is here and its background answers", async () => {
    await run.start({ agent: false });
    project = await ui.openSample();
    await choose();
    await ui.go(web.at("login"));
    await run.app.ui.locator(".pw-button").waitFor();
    const first = await seen("one tab");
    assert.ok(first.all.length >= 1, "the background sees a tab");
    sees(first, "/login");
    await run.shot("keeper-ready");
    const inside = await (
      await run.app.page((page) => page.url() === web.at("login"), "login")
    ).evaluate(() => document.documentElement.dataset.keeper ?? "");
    note("content", inside);
  });

  await step("after a tab is switched in the sidebar", async () => {
    await ui.newTab(web.at("other"));
    await sleep(500);
    sees(await seen("two tabs, second in front, after new tab"), "/other");
    await run.app.ui.locator(".sb-row-main").filter({ hasText: "login" }).click();
    await sleep(600);
    await ui.address().focus();
    sees(await seen("sidebar to login, keyboard in the address"), "/login");
    assert.equal(await run.app.ui.evaluate(() => document.activeElement?.id), "nagi-address");
    await run.app.ui.locator(".sb-row-main").filter({ hasText: "other" }).click();
    await sleep(600);
    sees(await seen("sidebar to other, keyboard left in the sidebar"), "/other");
  });

  await step("split view", async () => {
    await run.app.ui.getByRole("button", { name: "Split view", exact: true }).click();
    await sleep(800);
    const split = await seen("split view");
    assert.ok(
      ["/login", "/other"].some((path) => front(split).endsWith(path)),
      `split view still names a page: ${front(split)}`,
    );
    await run.app.ui.getByRole("button", { name: "Close split view", exact: true }).first().click();
    await sleep(400);
  });

  await step("an app from the side rail in front", async () => {
    await run.app.ui.getByRole("button", { name: "Add an app" }).click();
    await run.app.ui.getByRole("textbox", { name: "Web address" }).fill(web.at("app"));
    await run.app.ui.getByRole("textbox", { name: "Web address" }).press("Enter");
    await run.app.ui.locator(".ap-panel").waitFor();
    await run.app.page((page) => page.url() === web.at("app"), "the app");
    await sleep(400);
    sees(await seen("app in front"), "/app");
    await run.app.ui.locator(".ap-app").first().click();
    await sleep(500);
    sees(await seen("app put away"), "/other");
  });

  await step("the sheet, with and without the keyboard, a press inside, then closed", async () => {
    const first = await openSheet();
    note("open first", { shown: first.shown, usable: first.usable, url: first.page.url() });
    await until(rounded, "the sheet's round corners");
    await run.shot("sheet-open");
    await seen("sheet open");
    await first.page.locator("p").click();
    await sleep(300);
    await seen("after a press inside the sheet");
    await ui.address().focus();
    await seen("sheet open, keyboard in the address");
    await closeSheet();
    await sleep(400);
    sees(await seen("sheet closed"), "/other");
    await run.shot("sheet-closed");
    const second = await openSheet();
    note("open second", { shown: second.shown, usable: second.usable });
    await closeSheet();
  });

  await step("another manager gets a page of its own", async () => {
    const popups = async () =>
      (await run.app.pages()).filter((page) => page.url().startsWith(`chrome-extension://${ID}/`))
        .length;
    assert.equal(await popups(), 1);
    plant(run.data, BITWARDEN);
    await save("bitwarden");
    await until(async () => (await popups()) === 0, "the first manager's page to go");
    await save("onepassword");
    await openSheet();
    await until(rounded, "the round corners of the new sheet");
    assert.equal(await popups(), 1);
    await closeSheet();
    await save("none");
    await until(async () => (await popups()) === 0, "no page without a manager");
    await save("onepassword");
    await openSheet();
    await closeSheet();
  });

  await step("after a restart", async () => {
    await pages?.close().catch(() => {});
    pages = undefined;
    await run.start({ agent: false });
    await run.app.ui.waitForSelector(".gr, .sh");
    if (await run.app.ui.locator(".gr").isVisible()) await ui.openProject(project.name);
    await run.app.ui.locator(".pw-button").waitFor();
    await ui.go(web.at("login"));
    await sleep(800);
    // The browser brings it along by itself. Put in once more, it would lose the open pages.
    const background = await worker();
    await sleep(3000);
    assert.equal(await background.evaluate(() => chrome.runtime.id), ID, "it was started anew");
    sees(await seen("after restart"), "/login");
    const again = await openSheet();
    note("open after restart", { shown: again.shown, usable: again.usable });
    await closeSheet();
    writeFileSync(join(run.output, "findings.json"), JSON.stringify(findings, null, 2));
  });

  await pages?.close().catch(() => {});
  web.close();
});

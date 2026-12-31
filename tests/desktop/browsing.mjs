// What a hand used to Chrome does without thinking: links opened behind their page, addresses
// that finish themselves, and the keys that go with them, in the real window.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSafeServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

async function site() {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://x");
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><title>${pathname.slice(1) || "start"}</title>
      <p>${pathname}</p><p id="wide"></p>
      <a id="one" href="/one">One</a> <a id="two" href="/two">Two</a>
      <a id="apart" href="/apart" target="_blank">Apart</a>
      <a id="odd" href="nagi-test-nothing:hello">Odd</a>
      <script>wide.textContent = innerWidth</script>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    host: `127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** A site whose certificate nobody has signed. It is made here, with the program Git brings. */
async function unsigned() {
  const folder = mkdtempSync(join(tmpdir(), "nagi-certificate-"));
  const git = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  try {
    execFileSync(
      join(git, "../../../usr/bin/openssl.exe"),
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=localhost",
      ].concat("-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert),
      { stdio: "ignore", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
    );
    const server = createSafeServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (_, response) => {
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.setHeader("set-cookie", ["boat=red", "berth=4"]);
        response.end("<!doctype html><title>Unsigned</title><p>Behind a certificate</p>");
      },
    );
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    server.unref();
    return {
      url: `https://localhost:${server.address().port}/`,
      close: () => {
        server.closeAllConnections();
        server.close();
      },
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

part("browsing", async ({ run, ui, step }) => {
  const web = await site();
  const page = () => ui.page();
  /** The titles in the list, with a star at the one that is open. */
  const list = () =>
    page()
      .locator("[data-tabs] .sb-row-main")
      .evaluateAll((rows) =>
        rows.map((r) => r.title + (r.getAttribute("aria-current") ? "*" : "")).join(" "),
      );
  const lists = (want) =>
    until(async () => (await list()) === want, `the tabs to be ${want}`).catch(async (error) => {
      throw new Error(`${error.message}. They were ${await list()}`);
    });
  const loaded = (path) => run.app.page((p) => p.url() === `http://${web.host}${path}`, path);

  try {
    let start;
    await step("links opened behind their page stand next to it, already loaded", async () => {
      await run.start({ agent: false });
      await ui.openSample();
      start = await ui.go(`http://${web.host}/start`);
      await ui.newTab(`http://${web.host}/last`);
      await page().keyboard.press("Control+1");
      await lists("start* last");
      await start.click("#one", { modifiers: ["Control"] });
      await lists("start* one last");
      await start.click("#two", { button: "middle" });
      await lists("start* one two last");
      const wide = await start.evaluate(() => innerWidth);
      const two = await loaded("/two");
      // The test driver makes every page say that it is visible, so the size is what is asked.
      assert.equal(await two.evaluate(() => Number(wide.textContent)), wide, "its own width");
      await run.shot("links behind");
    });

    await step("a plain click on a link that wants its own tab still goes to it", async () => {
      await start.click("#apart");
      await lists("start one two apart* last");
      await page().keyboard.press("Control+w");
      await lists("start one two* last");
      await page().keyboard.press("Control+w");
      await page().keyboard.press("Control+w");
      await lists("start* last");
    });

    await step(
      "a right click on Back lists the pages before, and goes to the one chosen",
      async () => {
        await start.click("#one");
        await loaded("/one");
        await start.goto(`http://${web.host}/two`);
        const back = page().getByRole("button", { name: "Back", exact: true });
        await until(() => back.isEnabled(), "a way back");
        await back.click({ button: "right" });
        const items = page().getByRole("menuitem");
        await items.first().waitFor();
        assert.deepEqual(await items.allTextContents(), ["one", "start"]);
        await run.shot("pages before");
        await items.nth(1).click();
        await until(() => start.url().endsWith("/start"), "the first page again");
      },
    );

    await step(
      "a certificate nobody signed holds the page back until the person goes on",
      async () => {
        const safe = await unsigned();
        try {
          await ui.address().click();
          await ui.address().fill(safe.url);
          await page().keyboard.press("Enter");
          await page()
            .getByText(/Nobody that this computer trusts/)
            .waitFor();
          await run.shot("certificate");
          await page().getByRole("button", { name: "Open it anyway" }).click();
          await until(async () => (await start.title()) === "Unsigned", "the page behind it");
          const mark = page().getByRole("button", { name: /^Not secure/ });
          await mark.click();
          await page()
            .getByText(/although its certificate/)
            .waitFor();
          await page().getByText("2 cookies on this computer").waitFor();
          await run.shot("about the site");
          await page().getByRole("button", { name: "Clear its data" }).click();
          await page().getByText("Everything it kept here is gone.").waitFor();
          await page().keyboard.press("Escape");
        } finally {
          safe.close();
        }
        // Without its data the site is loaded again, and that can still be on its way.
        const back = () => start.goto(`http://${web.host}/start`).then(Boolean, () => false);
        await until(back, "the page from before");
      },
    );

    await step(
      "a link for a program that is not there says so, and stays where it is",
      async () => {
        // Pressed where it is, as the driver would wait for a page to come.
        const { x, y } = await start.locator("#odd").boundingBox();
        await start.mouse.click(x + 4, y + 4);
        await page()
          .getByText("No program on this computer opens nagi-test-nothing links.")
          .waitFor();
        assert.ok(start.url().endsWith("/start"));
        await run.shot("no program");
      },
    );

    await step("the address field finishes a known address", async () => {
      await ui.address().click();
      await page().keyboard.type("127.0", { delay: 40 });
      await until(async () => (await ui.address().inputValue()) === web.host, "the rest of it");
      await run.shot("address finished");
      await page().keyboard.press("Alt+Enter");
      await lists("start last start*").catch(() => lists("start last 127.0.0.1*"));
    });
  } finally {
    web.close();
  }
});

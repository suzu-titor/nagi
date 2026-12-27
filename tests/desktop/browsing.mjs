// What a hand used to Chrome does without thinking: links opened behind their page, addresses
// that finish themselves, and the keys that go with them, in the real window.
import assert from "node:assert/strict";
import { createServer } from "node:http";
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
      <script>wide.textContent = innerWidth</script>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    host: `127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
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
      // It draws once at its own size, and rests after that.
      await until(
        async () => (await two.evaluate(() => document.visibilityState)) === "hidden",
        "the page behind to rest",
      );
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

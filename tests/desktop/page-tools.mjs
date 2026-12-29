// Finding words on a page and changing its size, in the real window: what is counted, where it
// goes, what stays after a restart, and that keys pressed in the page itself work too.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { powershell, sleep, until } from "./app.mjs";
import { CHROMIUM } from "./engine.mjs";
import { part } from "./part.mjs";

/** A one-page PDF that says "tide" three times. */
function pdf() {
  const text = "BT /F1 24 Tf 40 200 Td (tide tide tide in a PDF) Tj ET";
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const starts = objects.map((object, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const table = `xref\n0 6\n0000000000 65535 f \n${starts.join("")}`;
  return `${out}${table}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`;
}

async function sites() {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://x");
    if (pathname === "/tides.pdf") {
      response.setHeader("content-type", "application/pdf");
      return response.end(pdf());
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><title>${pathname.slice(1)}</title><p>tide one</p>
      <div style="height:3000px"></div><p>Tide two, and tide three</p>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  const { port } = server.address();
  return {
    one: `http://127.0.0.1:${port}`,
    other: `http://localhost:${port}`,
    close: () => server.close(),
  };
}

const F3 = 0x72;

part("page-tools", async ({ run, ui, step }) => {
  const web = await sites();
  const page = () => ui.page();
  const field = () => page().getByRole("textbox", { name: "Find in page" });
  const says = (words) =>
    page().locator(".browser-find-count").getByText(words, { exact: true }).waitFor();
  const badge = () => page().getByRole("button", { name: /^Zoomed to/ });
  const tabs = async () => {
    const [project] = await run.app.invoke("workspace_list");
    return run.app.invoke("tab_list", { workspaceId: project.id });
  };
  const zoomOf = (tab) => tab.evaluate(() => devicePixelRatio);
  /** The page's size compared with the one it has without zoom. */
  const at = (tab, times, usual) =>
    until(async () => Math.abs((await zoomOf(tab)) / usual - times) < 0.01, `${times * 100}%`);
  const settle = () => page().evaluate(() => document.activeElement?.blur());

  try {
    let article;
    let usual;
    await step("Ctrl+F counts the words and goes from one to the next", async () => {
      await run.start({ agent: false });
      await ui.openSample();
      article = await ui.go(`${web.one}/article`);
      usual = await zoomOf(article);
      const tall = await article.evaluate(() => innerHeight);
      await page().keyboard.press("Control+f");
      await field().pressSequentially("tide", { delay: 30 });
      await says("1 of 3");
      assert.equal(await field().evaluate((el) => el === document.activeElement), true);
      const now = await article.evaluate(() => [document.visibilityState, innerHeight]);
      assert.equal(now[0], "visible", "the page stays in sight while it is searched");
      assert.ok(now[1] < tall && now[1] > tall - 80, "it makes room, and only for the field");
      await page().keyboard.press("Enter");
      await says("2 of 3");
      await until(() => article.evaluate(() => scrollY > 1000), "the page to go there");
      await page().keyboard.press("Shift+Enter");
      await says("1 of 3");
      await page().keyboard.press("F3");
      await says("2 of 3");
      await page().keyboard.press("Shift+F3");
      await says("1 of 3");
      await run.shot("find");
      await page().getByRole("button", { name: "Match case" }).click();
      await says("1 of 2");
      await field().fill("zebra");
      await says("No matches");
      await field().press("Escape");
      await field().waitFor({ state: "detached" });
      await until(
        async () => (await article.evaluate(() => innerHeight)) === tall,
        "its room back",
      );
    });

    await step("F3 pressed in the page itself searches again for the same words", async () => {
      await page().keyboard.press("Control+f");
      await field().fill("tide");
      await field().press("Escape");
      await run.app.invoke("browser_focus", { id: (await tabs())[0].id });
      const args = ["-File", join(import.meta.dirname, "key.ps1"), "-Data", run.data];
      args.push("-ProcessId", String(run.app.pid), "-Key", String(F3));
      if (CHROMIUM) args.push("-OwnChromium");
      assert.equal(await powershell(args), "1", "the page's window was not found");
      await field().waitFor();
      assert.equal(await field().inputValue(), "tide");
      await field().press("Escape");
    });

    await step("each half of a split is searched by itself", async () => {
      await ui.newTab(`${web.one}/beside`);
      await page().keyboard.press("Control+\\");
      await page().getByRole("separator", { name: "Split position" }).waitFor();
      await page().keyboard.press("Control+f");
      await field().fill("tide");
      await page()
        .getByText(/^\d of [23]$/)
        .waitFor();
      assert.equal(await page().locator(".browser-find").count(), 1);
      await run.shot("find in a split");
      await field().press("Escape");
      await page().keyboard.press("Control+\\");
      await page()
        .getByRole("separator", { name: "Split position" })
        .waitFor({ state: "detached" });
      await page().keyboard.press("Control+w");
      await until(async () => (await tabs()).length === 1, "the second tab to be gone");
    });

    await step("the words of a PDF are found too", async () => {
      await ui.address().click();
      await ui.address().fill(`${web.one}/tides.pdf`);
      await ui.address().press("Enter");
      await until(async () => (await tabs()).some((t) => t.url.endsWith(".pdf")), "the PDF");
      await ui.button("Reload").waitFor();
      // Asked before its reader is open, which must not spoil the search that comes after.
      await page().keyboard.press("Control+f");
      await field().fill("tide");
      // Enter looks again.
      const count = page().locator(".browser-find-count");
      const heard = [];
      await until(
        async () => {
          await sleep(1_500);
          heard.push(await count.innerText());
          if (/^\d of 3$/.test(heard.at(-1))) return true;
          await field().press("Enter");
          return false;
        },
        "the words in the PDF",
        30_000,
      ).catch((error) => {
        throw new Error(
          `${error.message}. It said: ${heard.map((h) => h || "nothing").join(", ")}`,
        );
      });
      await field().press("Escape");
    });

    await step("a page's size is its site's, and is there again after a restart", async () => {
      article = await ui.go(`${web.one}/article`);
      await settle();
      assert.equal(await badge().count(), 0);
      await page().keyboard.press("Control+=");
      await at(article, 1.1, usual);
      await page().keyboard.press("Control+NumpadAdd");
      await at(article, 1.25, usual);
      assert.equal(await badge().innerText(), "125%");
      await run.shot("zoom");
      const elsewhere = await ui.go(`${web.other}/elsewhere`);
      await at(elsewhere, 1, usual);
      const same = await ui.go(`${web.one}/another-page`);
      await at(same, 1.25, usual);

      assert.equal(await run.close(), 0);
      await run.start({ agent: false });
      const resume = page().getByRole("button", { name: /^Resume/ });
      if (await resume.count()) await resume.click();
      await page().waitForSelector(".sh");
      article = await ui.go(`${web.one}/article`);
      await at(article, 1.25, usual);
      await settle();
      await page().keyboard.press("Control+-");
      await at(article, 1.1, usual);
      await badge().click();
      await at(article, 1, usual);
      await badge().waitFor({ state: "detached" });
    });

    await step("sites that were not zoomed follow the size in Settings", async () => {
      await page().keyboard.press("Control+=");
      await at(article, 1.1, usual);
      const elsewhere = await ui.newTab(`${web.other}/elsewhere`);
      await ui.choose("Appearance", "Page zoom", "150%");
      await ui.closeSettings();
      await at(elsewhere, 1.5, usual);
      await settle();
      assert.equal(await badge().count(), 0, "150% is what every page has now");
      article = await ui.go(`${web.one}/again`);
      await at(article, 1.1, usual);
    });

    await step("clearing the history forgets what was zoomed", async () => {
      await run.app.invoke("browsing_data_clear", { kinds: ["history"], span: "all" });
      await at(article, 1.5, usual);
    });
  } finally {
    web.close();
  }
});

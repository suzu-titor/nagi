// Sticky notes in the real window: written over a page that goes on, kept through a crash and a
// restart, and found on the wall in Research. The opening in the page is looked at in a picture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

/** A page that counts the pictures it draws, as a video would, on a colour of its own. */
const RUNNING = `<!doctype html><title>Harbour camera</title>
  <body style="margin:0;background:rgb(0,90,60);color:#fff;font:20px sans-serif">
  <p id="count">0</p><p id="words">Two dozen waves are enough for most ports.</p>
  <script>
    let n = 0;
    const draw = () => { count.textContent = ++n; requestAnimationFrame(draw); };
    draw();
  </script>`;

async function camera() {
  const server = createServer((_, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(RUNNING);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

part("sticky", async ({ run, ui, step }) => {
  const web = await camera();
  const page = () => ui.page();
  const note = () => page().getByRole("region", { name: "Sticky note", exact: true });
  const paper = () => note().getByRole("textbox", { name: "Note", exact: true });
  const wall = () => page().getByRole("region", { name: "Notes", exact: true });
  const card = (name) => wall().locator("[data-note]").filter({ hasText: name });
  const kept = () => run.app.invoke("sticky_list");
  const words = async () =>
    (await kept()).map((n) => [n.title, n.body].filter(Boolean).join("\n")).sort();
  const holds = (expected, what) =>
    until(async () => JSON.stringify(await words()) === JSON.stringify(expected), what);
  const hasCaret = () =>
    until(() => paper().evaluate((el) => document.activeElement === el), "the caret in the note");
  const counted = (tab) => tab.evaluate(() => Number(document.querySelector("#count").textContent));

  /** The colours of the window as it is on the screen, at points of the interface. */
  const colours = async (points) => {
    const file = join(run.output, "colours.png");
    await run.app.screenshot(file);
    return page().evaluate(
      async ([data, points]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(picture.width, picture.height);
        const pen = canvas.getContext("2d");
        pen.drawImage(picture, 0, 0);
        const scale = picture.width / innerWidth;
        return points.map(([x, y]) => [
          ...pen.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3),
        ]);
      },
      [readFileSync(file).toString("base64"), points],
    );
  };
  const isPage = ([r, g, b]) => r < 30 && g > 60 && g < 120 && b < 90;

  let tab;
  try {
    await step("the shortcut puts a note over the page with the caret in it", async () => {
      await run.start({ agent: false });
      await ui.openSample();
      tab = await ui.go(web.url);
      await page().keyboard.press("Control+Shift+J");
      await hasCaret();
      await page().keyboard.type("Ask about the ferry\nThe 7:40 leaves from the other side.");
      await holds(["Ask about the ferry\nThe 7:40 leaves from the other side."], "the note");
      const [only] = await kept();
      assert.equal(only.sources[0]?.url, web.url);
      await note().getByText("Harbour camera").waitFor();
    });

    await step("the page goes on beneath it and is seen right up to its edge", async () => {
      const before = await counted(tab);
      await until(async () => (await counted(tab)) > before + 20, "the page to go on drawing");
      assert.equal(await tab.evaluate(() => document.visibilityState), "visible");
      const box = await note().boundingBox();
      const middle = box.y + box.height / 2;
      const [inside, left, below] = await colours([
        [box.x + box.width / 2, middle + 40],
        [box.x - 5, middle],
        [box.x + box.width / 2, box.y + box.height + 5],
      ]);
      assert.ok(!isPage(inside), `the note is there: ${inside}`);
      assert.ok(isPage(left), `the page is there beside it: ${left}`);
      assert.ok(isPage(below), `the page is there under it: ${below}`);
      await run.shot("over a page");
    });

    await step("it is dragged by its top edge, and the opening goes with it", async () => {
      const from = await note().boundingBox();
      const grip = await note()
        .getByRole("button", { name: /^Move the note/ })
        .boundingBox();
      const at = [grip.x + grip.width / 2, grip.y + grip.height / 2];
      await page().mouse.move(...at);
      await page().mouse.down();
      await page().mouse.move(at[0] - 340, at[1] + 90, { steps: 12 });
      await page().mouse.up();
      const moved = await until(async () => {
        const now = await note().boundingBox();
        return Math.abs(now.x - from.x + 340) < 2 && Math.abs(now.y - from.y - 90) < 2 && now;
      }, "the note to follow");
      await sleep(200);
      const [left, inside] = await colours([
        [from.x + from.width - 10, from.y + from.height / 2],
        [moved.x + moved.width / 2, moved.y + moved.height / 2 + 40],
      ]);
      assert.ok(isPage(left), `the page is whole where the note was: ${left}`);
      assert.ok(!isPage(inside), `the note is where it was put: ${inside}`);
      await paper().click();
      await page().keyboard.press("End");
      await run.shot("dragged");
    });

    await step("a menu of the bar opens over the page with a note on it", async () => {
      await ui.button("More").click();
      await page().getByRole("menu").waitFor();
      await sleep(300);
      await run.shot("menu and note");
      await page().keyboard.press("Escape");
      await sleep(300);
      const box = await note().boundingBox();
      const [inside] = await colours([[box.x + box.width / 2, box.y + box.height / 2 + 40]]);
      assert.ok(!isPage(inside), `the note keeps its opening: ${inside}`);
    });

    await step("Escape puts it away and the page is whole again", async () => {
      const box = await note().boundingBox();
      await paper().click();
      await page().keyboard.press("Escape");
      await note().waitFor({ state: "detached" });
      await sleep(200);
      const [there] = await colours([[box.x + box.width / 2, box.y + box.height / 2]]);
      assert.ok(isPage(there), `the page is whole: ${there}`);
      await page().keyboard.press("Control+Shift+J");
      await hasCaret();
      assert.match(await paper().inputValue(), /^Ask about the ferry/);
    });

    await step("what was typed a moment before a crash is there afterwards", async () => {
      await note().getByRole("button", { name: "New note" }).click();
      await hasCaret();
      const box = await note().boundingBox();
      await page().keyboard.type("Typed just before the crash");
      // As long as it takes to be written down, which nobody notices.
      await sleep(700);
      await run.kill();
      await run.start({ agent: false });
      await page()
        .getByRole("button", { name: /^Resume/ })
        .click();
      await note().waitFor();
      await until(
        async () => (await paper().inputValue()) === "Typed just before the crash",
        "the same note",
      );
      await sleep(400);
      const now = await note().boundingBox();
      assert.deepEqual([now.x, now.y], [box.x, box.y]);
    });

    await step("quitting in the middle of a word loses nothing", async () => {
      await paper().click();
      await page().keyboard.press("Control+End");
      await page().keyboard.type(", and after it");
      assert.equal(await run.close(), 0);
      await run.start({ agent: false });
      await page()
        .getByRole("button", { name: /^Resume/ })
        .click();
      await holds(
        [
          "Ask about the ferry\nThe 7:40 leaves from the other side.",
          "Typed just before the crash, and after it",
        ],
        "both notes",
      );
    });

    await step("in Build the note is on the work and belongs to the project", async () => {
      await ui.layout("Build").click();
      await note().getByRole("button", { name: "New note" }).click();
      await hasCaret();
      await page().keyboard.type("Rename the takes");
      await until(async () => (await kept()).length === 3, "the third note");
      assert.deepEqual((await kept())[0].sources, []);
      await run.shot("in Build");
    });

    await step("Research has them all on a wall, to be found, pinned and opened", async () => {
      await ui.layout("Research").click();
      await note().getByRole("button", { name: "All notes" }).click();
      await card("Ask about the ferry").waitFor();
      await note().waitFor({ state: "detached" });
      assert.equal(await wall().locator("[data-note]").count(), 3);
      await wall().getByRole("textbox", { name: "Search notes" }).fill("harbour camera");
      await until(async () => (await wall().locator("[data-note]").count()) === 2, "two found");
      await wall().getByRole("textbox", { name: "Search notes" }).fill("");
      await card("Ask about the ferry").hover();
      await card("Ask about the ferry").getByRole("button", { name: "Pin to the top" }).click();
      await until(async () => (await kept()).find((n) => n.pinned), "the pin");
      const [first] = await wall().locator("[data-note]").allInnerTexts();
      assert.match(first, /Ask about the ferry/);
      await run.shot("wall");
      await card("Ask about the ferry")
        .getByRole("button", { name: /^Ask about/ })
        .click();
      await until(async () => /^Ask/.test(await paper().inputValue()), "the note taken off");
      await paper().press("Escape");
    });

    await step("one is deleted and brought back, and one becomes a page", async () => {
      await card("Rename the takes").click({ button: "right" });
      await page()
        .getByRole("menuitem", { name: /^Delete note/ })
        .click();
      await until(async () => (await kept()).length === 2, "the note to be gone");
      await ui.button("Undo").click();
      await until(async () => (await kept()).length === 3, "the note to be back");
      await card("Rename the takes").waitFor();
      await card("Rename the takes").click({ button: "right" });
      await page()
        .getByRole("menuitem", { name: /^Make it a/ })
        .click();
      await until(async () => (await kept()).length === 2, "the note to be a page");
      const [project] = await run.app.invoke("workspace_list");
      const pages = await run.app.invoke("note_list", {
        workspaceId: project.id,
        notebookId: null,
      });
      assert.ok(pages.some((p) => p.title === "Rename the takes"));
    });

    await step("selected words of a page go into a note from its menu", async () => {
      await ui.layout("Browse").click();
      tab = await ui.go(web.url);
      const line = tab.locator("#words");
      await line.click({ clickCount: 3 });
      await line.click({ button: "right" });
      await ui.menu("Add to note").click();
      await hasCaret();
      const expected = "Harbour camera\n> Two dozen waves are enough for most ports.";
      await until(async () => (await paper().inputValue()) === expected, "the words in the note");
      await until(async () => (await words()).includes(expected), "the note to be kept");
      assert.match((await kept())[0].sources[0].excerpt, /^Two dozen waves/);
      await run.shot("words of a page");
      noProblems(run);
    });
  } finally {
    web.close();
  }
});

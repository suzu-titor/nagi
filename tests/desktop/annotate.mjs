// Parts of a page pointed at for a build, in the real engine: what the page notices of it, what
// is read, a drawn rectangle, the keys, and Escape in the page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";

/** A page that writes down everything it is told about the pointer and the keyboard. */
const PAGE = `<!doctype html><title>Harbour shop</title>
  <body style="margin:0;font:16px sans-serif;height:2400px">
  <main style="padding:40px"><h1>Harbour shop</h1>
  <form id="order"><button class="buy" type="button" style="width:160px;height:48px;color:rgb(1,2,3)">Buy a ticket</button>
  <input name="card" value="4111 secret" placeholder="Card number"></form>
  <p class="note">Two dozen waves</p></main>
  <script>
    window.heard = [];
    for (const kind of ["pointerdown","mousedown","mouseup","click","mousemove","keydown","focusin"])
      addEventListener(kind, (e) => heard.push(kind), true);
  </script>`;

part("annotate", async ({ run, ui, step }) => {
  const server = createServer((_, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(PAGE);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/?token=1`;
  const told = () => ui.page().evaluate(() => window.told ?? []);
  const next = async (count, name = "pick:picked") => {
    const all = () => told().then((list) => list.filter((e) => e.event === name));
    return (
      await until(async () => (await all()).length > count && all(), `${name} ${count + 1}`)
    ).at(-1).payload;
  };
  const call = (command, args) => run.app.invoke(command, args);

  /** The colours of the window as it is on the screen, at points of the interface. */
  const colours = async (points) => {
    const file = join(run.output, "colours.png");
    await run.app.screenshot(file);
    return ui.page().evaluate(
      async ([data, points]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const pen = new OffscreenCanvas(picture.width, picture.height).getContext("2d");
        pen.drawImage(picture, 0, 0);
        const scale = picture.width / innerWidth;
        return points.map(([x, y]) => [
          ...pen.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3),
        ]);
      },
      [readFileSync(file).toString("base64"), points],
    );
  };

  const zoomTo = async (factor) => {
    let now = await call("browser_zoom", { id, step: "reset" });
    while (now < factor) now = await call("browser_zoom", { id, step: "in" });
    assert.equal(now, factor);
    await sleep(300);
  };

  let tab;
  let id;
  const heard = () => tab.evaluate(() => window.heard.slice());
  try {
    await step("a click on a part tells Nagi of it, and the page of nothing", async () => {
      // NAGI_ANNOTATE_SCALE looks at another scale of the screen.
      const scale = process.env.NAGI_ANNOTATE_SCALE;
      await run.start({ browser: scale ? `--force-device-scale-factor=${scale}` : "" });
      await ui.openSample();
      tab = await ui.go(url);
      await ui.page().evaluate(async () => {
        window.told = [];
        const T = window.__TAURI_INTERNALS__;
        for (const event of ["pick:picked", "pick:moved", "pick:ended", "pick:missed"])
          await T.invoke("plugin:event|listen", {
            event,
            target: { kind: "Webview", label: T.metadata.currentWebview.label },
            handler: T.transformCallback((e) => window.told.push({ event, payload: e.payload })),
          });
      });
      id = await ui.page().locator("[data-page-id]").getAttribute("data-page-id");
      assert.ok(id, "the tab");
      await call("pick_start", { id, mode: "element" });
      const box = await tab.locator(".buy").boundingBox();
      await tab.mouse.move(box.x + 20, box.y + 20);
      await sleep(200);
      await tab.mouse.click(box.x + 20, box.y + 20);
      const picked = await next(0);
      assert.equal(picked.name, "button.buy");
      assert.deepEqual(await heard(), []);
      await run.shot("picked");
    });

    await step("keys go to what is beside and around it", async () => {
      await call("pick_step", { id, to: "next" });
      const field = await next(1);
      assert.ok(!JSON.stringify(field).includes("4111"), "what is typed stays in the page");
      await call("pick_step", { id, to: "parent" });
      assert.equal((await next(2)).name, "form#order");
    });

    await step(
      "the mark stays under the pointer, and goes along when the page is scrolled",
      async () => {
        await call("pick_step", { id, to: "here" });
        const from = await next(3);
        await tab.mouse.move(120, 130);
        await tab.evaluate(() => scrollTo(0, 40));
        const moved = await next(0, "pick:moved");
        assert.equal(Math.round(from.spot.y - moved.spot.y), 40);
        await tab.mouse.move(130, 90);
        // At the size of the screen and at another one, the mark lies on the part and not beside it.
        for (const factor of [1, 1.5]) {
          await zoomTo(factor);
          await call("pick_step", { id, to: "here" });
          await sleep(400);
          const part = await tab.locator("form").boundingBox();
          const pane = await ui.page().locator("[data-page-id]").boundingBox();
          const at = (x, y) => [pane.x + x * factor, pane.y + y * factor];
          const [corner, end, beside, below] = await colours([
            at(part.x + 4, part.y + part.height - 3),
            at(part.x + part.width - 4, part.y + part.height - 3),
            at(part.x - 6, part.y + 10),
            at(part.x + 10, part.y + part.height + 6),
          ]);
          const amber = ([r, , b]) => r - b > 20;
          const said = JSON.stringify({ factor, corner, end, beside, below });
          assert.ok(amber(corner) && amber(end) && !amber(beside) && !amber(below), said);
        }
        await zoomTo(1);
        await run.shot("still marked");
      },
    );

    await step("a rectangle is drawn over any part of it", async () => {
      await tab.evaluate(() => scrollTo(0, 60));
      await call("pick_start", { id, mode: "region" });
      await tab.mouse.move(30, 20);
      await tab.mouse.down();
      await tab.mouse.move(120, 90, { steps: 4 });
      await tab.mouse.move(230, 140, { steps: 4 });
      await tab.mouse.up();
      const area = await next(6);
      assert.equal(area.region, true);
    });

    await step("its picture is cut to the part, without the mark on it", async () => {
      await call("pick_start", { id, mode: "element" });
      await tab.evaluate(() => scrollTo(0, 0));
      const box = await tab.locator(".buy").boundingBox();
      await tab.mouse.click(box.x + 20, box.y + 20);
      const { picture } = await next(7);
      const seen = await ui.page().evaluate(async (src) => {
        const image = await createImageBitmap(
          new Blob([Uint8Array.from(atob(src.split(",")[1]), (c) => c.charCodeAt(0))]),
        );
        const pen = new OffscreenCanvas(image.width, image.height).getContext("2d");
        pen.drawImage(image, 0, 0);
        const corner = [...pen.getImageData(2, 2, 1, 1).data.slice(0, 3)];
        return { ratio: image.width / image.height, corner };
      }, picture);
      assert.ok(Math.abs(seen.ratio - 176 / 64) < 0.1, `the shape: ${seen.ratio}`);
      assert.deepEqual(seen.corner, [255, 255, 255]);
    });

    await step("Escape in the page ends it", async () => {
      await call("pick_start", { id, mode: "element" });
      await tab.mouse.move(100, 100);
      await tab.keyboard.press("Escape");
      await next(0, "pick:ended");
      await tab.mouse.click(60, 60);
      await until(
        async () => (await heard()).includes("click"),
        "the page to have its clicks back",
      );
    });
    await step("in Build, notes on two parts go out with the message", async () => {
      await ui.page().getByRole("radio", { name: "Build", exact: true }).first().click();
      await ui.page().getByRole("button", { name: "Right panel" }).click();
      const picker = ui.page().getByRole("region", { name: "Open a surface" });
      await picker.getByRole("button", { name: /^Browser/ }).click();
      await ui.page().getByRole("button", { name: "Point at parts of the page" }).click();
      const words = ui.page().getByRole("textbox", { name: "What about it?" });
      await ui
        .page()
        .getByRole("button", { name: /^Click a part of the page/ })
        .waitFor();
      await until(async () => {
        const box = await tab.locator(".buy").boundingBox();
        await tab.mouse.click(box.x + 20, box.y + 20);
        return words.isVisible();
      }, "the note beside the part");
      await run.shot("note beside the part");
      await words.fill("Make it green");
      await words.press("Enter");
      await words.waitFor({ state: "detached" });
      await until(async () => {
        await tab.mouse.click(60, 60);
        return words.isVisible();
      }, "the second note");
      await words.fill("Shorter heading");
      await run.shot("a second note");
      await words.press("Control+Enter");
      const chips = ui.context();
      await chips.getByText("Make it green").waitFor();
      await chips.getByText("Shorter heading").waitFor();
      await run.shot("on the message");
      await ui.send().click();
      await ui.yes().click();
      const [project] = await call("workspace_list");
      const { id: runId } = await ui.lastRun(project.id);
      const sent = await call("run_prompt", { runId });
      const fence = sent.indexOf("-----BEGIN");
      for (const said of ["Make it green", "Shorter heading"]) {
        const at = sent.indexOf(said);
        assert.ok(at >= 0 && at < fence, `${said} stands outside the page's words`);
      }
      assert.ok(sent.indexOf("Buy a ticket") > fence);
      assert.ok(!sent.includes("4111"));
      assert.equal(sent.match(/Part of a page\.png/g)?.length, 2, "both pictures");
      await ui.page().getByRole("tab", { name: "Browser" }).waitFor();
      await run.shot("answered");
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

// Tab groups and the sound of a tab in the real window: made, folded, moved and named, kept
// after a restart, and a volume that reaches what a page plays, also in a frame of another site.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

/** Two seconds of a tone far too quiet to hear, which still counts as sound. */
function tone() {
  const rate = 8000;
  const data = Buffer.alloc(rate * 4);
  for (let i = 0; i < rate * 2; i += 1)
    data.writeInt16LE(Math.round(60 * Math.sin((i * 440 * 2 * Math.PI) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

async function sounds() {
  const wav = tone();
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/tone.wav") {
      res.setHeader("content-type", "audio/wav");
      return res.end(wav);
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    const other = `http://localhost:${server.address().port}/frame`;
    const player = `<audio src="/tone.wav" loop></audio>`;
    if (path === "/frame") return res.end(`<!doctype html><title>Frame</title>${player}`);
    if (path === "/graph")
      return res.end(`<!doctype html><title>Graph</title>
        <script>
          function play() {
            const graph = new AudioContext();
            const source = graph.createOscillator();
            const quiet = graph.createGain();
            quiet.gain.value = 0.002;
            source.connect(quiet).connect(graph.destination);
            source.start();
          }
        </script>`);
    res.end(`<!doctype html><title>Radio</title>${player}<iframe src="${other}"></iframe>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    at: (path) => `http://127.0.0.1:${server.address().port}${path}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The volume a document's player really has, which the page itself is not shown. */
async function played(page, frame = page) {
  const session = await page.context().newCDPSession(frame);
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
    });
    const { result } = await session.send("Runtime.evaluate", {
      contextId: executionContextId,
      expression: "document.querySelector('audio').volume",
    });
    return Math.round(result.value * 100) / 100;
  } finally {
    await session.detach().catch(() => {});
  }
}

/** Starts the player of a document as its button would. */
const start = (frame) => frame.evaluate(() => document.querySelector("audio").play());

part("groups", async ({ run, docs, ui, step }) => {
  const radio = await sounds();
  const page = () => ui.page();
  const list = () => page().getByRole("list", { name: "Tabs" });
  const row = (name) => list().getByRole("button", { name, exact: true });
  const here = () => list().locator('[data-tab][aria-current="page"]');
  const group = (name) => list().getByRole("button", { name: `Tab group ${name}`, exact: true });
  const choose = async (at, ...names) => {
    await at.click({ button: "right" });
    for (const name of names) {
      const item = page().getByRole("menuitem", { name, exact: true });
      await item.click();
    }
  };
  /** The rows from the top down, a tab in a group with a mark before it. */
  const rows = () =>
    list()
      .locator("[data-line]")
      .evaluateAll((all) =>
        all.map((el) =>
          el.dataset.tab
            ? `${el.closest("[data-color]") ? "- " : ""}${el.title}`
            : `# ${el.getAttribute("aria-label").slice(10)}`,
        ),
      );
  const shows = async (expected) => {
    let now;
    await until(
      async () => {
        now = await rows();
        return JSON.stringify(now) === JSON.stringify(expected);
      },
      `the rows ${expected.join(", ")}`,
    ).catch((error) => {
      throw new Error(`${error.message}; they are ${now?.join(", ")}`);
    });
  };
  /** Moves the volume of a tab as a hand does, to about this part of its way. */
  const setVolume = async (at, percent) => {
    await at.click({ button: "right" });
    const slider = page().getByRole("slider", { name: "Volume" });
    await slider.focus();
    await slider.press("End");
    for (let value = 100; value > percent; value -= 5) await slider.press("ArrowLeft");
    assert.equal(await slider.inputValue(), String(percent));
    assert.ok(await slider.isVisible(), "the menu stays open");
    await page().keyboard.press("Escape");
  };
  let project;
  let titles;

  try {
    await step("a group is begun from the menu of a tab, named, and joined", async () => {
      await run.start({ agent: false, sound: true });
      project = await ui.openSample();
      await ui.go(docs.guide);
      await ui.newTab(docs.ferry);
      await ui.newTab(radio.at("/"));
      await until(async () => (await rows()).includes("Radio"), "three tabs");
      titles = await rows();
      assert.equal(titles.length, 3);
      await choose(row(titles[0]), "Add to new group");
      const name = page().getByRole("textbox", { name: "Name of the tab group" });
      await name.fill("Harbour");
      await name.press("Enter");
      await shows(["# Harbour", `- ${titles[0]}`, titles[1], titles[2]]);
      await choose(row(titles[1]), "Add to group", "Harbour");
      await shows(["# Harbour", `- ${titles[0]}`, `- ${titles[1]}`, titles[2]]);
      await run.shot("group");
    });

    await step("a tab is dragged in, and out again", async () => {
      const drag = async (from, to, more = 0) => {
        const a = await from.boundingBox();
        const b = await to.boundingBox();
        await page().mouse.move(a.x + 50, a.y + a.height / 2);
        await page().mouse.down();
        await page().mouse.move(a.x + 50, b.y + b.height / 2 + more, { steps: 8 });
        await sleep(200);
        await page().mouse.up();
      };
      await drag(row("Radio"), row(titles[1]));
      await shows(["# Harbour", `- ${titles[0]}`, "- Radio", `- ${titles[1]}`]);
      await drag(row("Radio"), row(titles[1]), 26);
      await shows(["# Harbour", `- ${titles[0]}`, `- ${titles[1]}`, "Radio"]);
    });

    await step("a folded group hides its tabs, and is still folded after a restart", async () => {
      await group("Harbour").click();
      await shows(["# Harbour", "Radio"]);
      await run.close();
      await run.start({ agent: false, sound: true });
      if (await page().locator(".gr").isVisible()) await ui.openProject(project.name);
      await shows(["# Harbour", "Radio"]);
      await group("Harbour").click();
      await shows(["# Harbour", `- ${titles[0]}`, `- ${titles[1]}`, "Radio"]);
    });

    await step(
      "closing the last tab of a group ends it, and opening it again brings both back",
      async () => {
        await choose(group("Harbour"), "Close group");
        await shows(["Radio"]);
        await ui.button("Undo").click();
        await until(async () => (await rows()).length === 4, "the group and its tabs");
        assert.ok((await rows()).includes("# Harbour"));
        await choose(group("Harbour"), "Ungroup");
        await until(async () => (await rows()).length === 3, "the tabs without a group");
      },
    );

    await step("the volume of a tab reaches what plays, and the page does not notice", async () => {
      const web = await ui.go(radio.at("/?loud"));
      const frame = await until(
        () => web.frames().find((f) => f.url().endsWith("/frame")),
        "the frame of another site",
      );
      await start(web);
      await start(frame);
      assert.equal(await played(web), 1);
      await setVolume(here(), 30);
      await until(async () => (await played(web)) === 0.3, "the page to be turned down");
      await until(async () => (await played(web, frame)) === 0.3, "the frame to be turned down");
      const own = () => web.evaluate(() => document.querySelector("audio").volume);
      assert.equal(await own(), 1);
      await web.evaluate(() => {
        document.querySelector("audio").volume = 0.5;
      });
      assert.equal(await own(), 0.5);
      assert.equal(await played(web), 0.15);
    });

    await step("it is kept for the next page and after a restart, and comes back up", async () => {
      let web = await ui.go(radio.at("/?again"));
      await start(web);
      await until(async () => (await played(web)) === 0.3, "the next page to be turned down");
      await run.close();
      await run.start({ agent: false, sound: true });
      if (await page().locator(".gr").isVisible()) await ui.openProject(project.name);
      web = await ui.go(radio.at("/?restarted"));
      await start(web);
      await until(async () => (await played(web)) === 0.3, "the page after a restart");
      await setVolume(here(), 100);
      await until(async () => (await played(web)) === 1, "the page to be as loud as it asks");
      await choose(here(), "Mute tab");
      await list().getByRole("img", { name: "Muted" }).waitFor();
      await choose(here(), "Unmute tab");
      await list().getByRole("img", { name: "Muted" }).waitFor({ state: "detached" });
    });

    await step("a sound that was there first is owned up to", async () => {
      const set = async (volume) =>
        run.app.invoke("tab_set_sound", {
          ...{ id: await here().getAttribute("data-tab"), volume, muted: false },
        });
      const ready = await ui.go(radio.at("/graph?turned-down-first"));
      await set(90);
      await ready.evaluate(() => window.play());
      await sleep(1_500);
      assert.equal(await set(80), true, "a sound that began after the tab was turned down");
      await set(100);
      const web = await ui.go(radio.at("/graph"));
      await web.evaluate(() => window.play());
      await sleep(1_500);
      await setVolume(here(), 50);
      await page().getByText("began to play before").waitFor();
      await run.shot("reload-for-volume");
      await web.evaluate(() => (window.isOld = true));
      await ui.button("Reload page").click();
      const isNew = () => !window.isOld && typeof window.__nagiVolume === "function";
      await until(() => web.evaluate(isNew), "a reload");
      await web.evaluate(() => window.play());
      await sleep(1_500);
      assert.equal(await set(40), true, "the page after it was loaded again");
    });
    noProblems(run);
  } finally {
    radio.close();
  }
});

// The player in the sidebar and the tiles over the tabs, in the real window: what a page plays
// out of sight is shown, steered and stopped from there, and a site stays at hand as a tile.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

const SECONDS = 90;
/** A tone far too quiet to hear, which still counts as sound. */
function tone() {
  const rate = 8000;
  const data = Buffer.alloc(rate * SECONDS * 2);
  for (let i = 0; i < rate * SECONDS; i += 1)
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

/** As the players of music sites: the sound is not part of the page, and it knows of songs. */
const RADIO = `<!doctype html><title>Harbour Radio</title><script>
  const songs = ["Harbour song", "Second song"];
  let at = 0;
  const sound = new Audio("/tone.wav");
  const tell = () => {
    navigator.mediaSession.metadata = new MediaMetadata({ title: songs[at], artist: "The Tides" });
  };
  const next = () => { at = 1; tell(); };
  function begin() {
    tell();
    navigator.mediaSession.setActionHandler("nexttrack", next);
    return sound.play();
  }
</script>`;
/** A film without an end, drawn and recorded by the page itself, with a tone nobody hears. */
const FILM = `<!doctype html><title>Film</title><video></video><script>
  async function begin() {
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 36 });
    const draw = canvas.getContext("2d");
    const paint = setInterval(() => draw.fillRect(Math.random() * 60, 4, 4, 4), 40);
    const graph = new AudioContext();
    const source = graph.createOscillator();
    const quiet = graph.createGain();
    quiet.gain.value = 0.002;
    const out = graph.createMediaStreamDestination();
    source.connect(quiet).connect(out);
    source.start();
    const film = canvas.captureStream(25);
    film.addTrack(out.stream.getAudioTracks()[0]);
    const parts = [];
    const recorder = new MediaRecorder(film, { mimeType: "video/webm;codecs=vp8,opus" });
    recorder.ondataavailable = (e) => parts.push(e.data);
    recorder.start();
    await new Promise((done) => setTimeout(done, 2500));
    recorder.stop();
    await new Promise((done) => { recorder.onstop = done; });
    clearInterval(paint);
    const video = document.querySelector("video");
    video.src = URL.createObjectURL(new Blob(parts, { type: "video/webm" }));
    video.loop = true;
    // A clip this short would not count, and a broadcast has no end.
    Object.defineProperty(video, "duration", { value: Infinity });
    await video.play();
  }
</script>`;

async function station() {
  const wav = tone();
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/tone.wav") {
      // In pieces, or nothing can be sought in it.
      const from = Number(/bytes=(\d+)/.exec(req.headers.range ?? "")?.[1] ?? 0);
      res.writeHead(206, {
        "content-type": "audio/wav",
        "accept-ranges": "bytes",
        "content-range": `bytes ${from}-${wav.length - 1}/${wav.length}`,
        "content-length": wav.length - from,
      });
      return res.end(wav.subarray(from));
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (path === "/film") return res.end(FILM);
    if (path === "/radio") return res.end(RADIO);
    const other = `http://localhost:${server.address().port}/radio`;
    res.end(`<!doctype html><title>Story with a player</title><iframe src="${other}"></iframe>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return {
    at: (path) => `http://127.0.0.1:${server.address().port}${path}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

part("player", async ({ run, docs, ui, step }) => {
  const radio = await station();
  const page = () => ui.page();
  const card = () => page().getByRole("region", { name: "Now playing" });
  const button = (name) => card().getByRole("button", { name, exact: true });
  const list = () => page().getByRole("list", { name: "Tabs" });
  const row = (name) => list().getByRole("button", { name, exact: true });
  const tiles = () => page().getByRole("list", { name: "Pinned sites" }).getByRole("button");
  const begin = (frame) => frame.evaluate(() => globalThis.begin());
  try {
    let web;
    let project;
    await step(
      "what plays out of sight is on a card, and stays away from its own page",
      async () => {
        await run.start({ agent: false, sound: true });
        project = await ui.openSample();
        await ui.go(docs.guide);
        await ui.newTab(radio.at("/radio"));
        web = await ui.go(radio.at("/radio"));
        await begin(web);
        await sleep(1500);
        assert.equal(await card().count(), 0, "its own page is in sight");
        await list().getByRole("button").first().click();
        await card().waitFor();
        await card().getByText("Harbour song").waitFor();
        await card().getByText("The Tides").waitFor();
        await card().getByText("1:30").waitFor();
        await run.shot("card");
      },
    );

    await step("it is paused, moved on and sent to the next song from there", async () => {
      await button("Pause").click();
      await until(() => web.evaluate(() => sound.paused), "a pause");
      await button("Play").waitFor();
      await button("Play").click();
      await until(async () => !(await web.evaluate(() => sound.paused)), "the sound again");
      const bar = card().getByRole("slider", { name: "Position" });
      await bar.focus();
      await bar.press("End");
      for (let i = 0; i < 6; i += 1) await bar.press("ArrowLeft");
      await until(() => web.evaluate(() => sound.currentTime > 55), "a later place in the song");
      assert.equal(await button("Previous").isDisabled(), true, "the page knows no song before");
      await button("Next").click();
      await card().getByText("Second song").waitFor();
    });

    await step("the volume there is the tab's", async () => {
      await button("Mute").click();
      await button("Unmute").waitFor();
      await list().getByRole("img", { name: "Muted" }).waitFor();
      await button("Unmute").click();
      await button("Mute").waitFor();
    });

    await step("it is there in Build too, and leads back to its tab", async () => {
      await ui.layout("Build").click();
      await card().getByText("Second song").waitFor();
      await run.shot("card-in-build");
      await card()
        .getByRole("button", { name: /Second song/ })
        .click();
      await until(async () => (await card().count()) === 0, "the page itself");
      assert.equal(
        await list().locator('[aria-current="page"]').getAttribute("title"),
        "Harbour Radio",
      );
    });

    await step("the cross stops it", async () => {
      await list().getByRole("button").first().click();
      await button("Stop playing").click();
      await until(() => web.evaluate(() => sound.paused), "silence");
      assert.equal(await card().count(), 0);
    });

    await step("a player inside a frame of another site is found", async () => {
      const story = await ui.newTab(radio.at("/story"));
      const frame = () => story.frames().find((f) => f.url().endsWith("/radio"));
      await until(frame, "the frame");
      await begin(frame());
      await list().getByRole("button").first().click();
      await card().getByText("Harbour song").waitFor();
      await button("Stop playing").click();
      await until(() => frame().evaluate(() => sound.paused), "silence in the frame");
    });

    await step("a video leaves its page and goes back", async () => {
      const film = await ui.newTab(radio.at("/film"));
      await begin(film);
      await list().getByRole("button").first().click();
      await card().getByText("Live").waitFor();
      const out = () => film.evaluate(() => !!document.pictureInPictureElement);
      await button("Float the video over other windows").click();
      await until(out, "the video in a window of its own");
      await button("Put the video back").click();
      await until(async () => !(await out()), "the video in its page");
      await button("Stop playing").click();
    });

    await step(
      "a site becomes a tile, which leads to its open tab, also after a restart",
      async () => {
        assert.equal(await tiles().count(), 0);
        const before = await list().getByRole("listitem").count();
        await row("Harbour Radio").click({ button: "right" });
        await page().getByRole("menuitem", { name: "Pin tab" }).click();
        await until(async () => (await tiles().count()) === 1, "a tile");
        await until(
          async () => (await list().getByRole("listitem").count()) === before - 1,
          "tab leaves the list",
        );
        await tiles().first().click();
        await until(
          async () => (await tiles().first().getAttribute("aria-current")) === "page",
          "it",
        );
        await run.shot("tile");
        await run.close();
        await run.start({ agent: false, sound: true });
        if (await page().locator(".gr").isVisible()) await ui.openProject(project.name);
        await until(async () => (await tiles().count()) === 1, "the tile again");
        await tiles().first().click();
        assert.equal(
          await list().getByRole("listitem").count(),
          before - 1,
          "no second tab for it",
        );
        await tiles().first().click({ button: "right" });
        await page().getByRole("menuitem", { name: "Unpin" }).click();
        await until(async () => (await tiles().count()) === 0, "no tile");
        await until(
          async () => (await list().getByRole("listitem").count()) === before,
          "tab back in the list",
        );
      },
    );
    noProblems(run);
  } finally {
    radio.close();
  }
});

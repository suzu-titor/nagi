// What a browser engine owes the person beneath the window: processes without rights, sites kept
// apart, crashes that stay small, files, print and video. The same on WebView2 and on Chromium.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { powershell, sleep, until } from "./app.mjs";
import { targets } from "./engine.mjs";
import { part } from "./part.mjs";

/** Windows' names for how much a process is trusted. */
const LEVELS = { 0: "untrusted", 4096: "low", 8192: "medium", 12288: "high" };
/** A second of blue and silence, encoded with H.264 Baseline and AAC-LC. */
const VIDEO = process.env.NAGI_TEST_VIDEO ?? join(import.meta.dirname, "blue.mp4");

const PAGE = `<!doctype html><title>Parts</title><h1>Parts</h1>
  <input id="pick" type="file"><p id="picked"></p>
  <div id="drop" style="width:300px;height:120px;border:1px solid">Drop here</div>
  <script>
    pick.onchange = async () => { picked.textContent = pick.files[0].name + ": " + await pick.files[0].text(); };
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = async (e) => { e.preventDefault(); drop.textContent = e.dataTransfer.files[0].name + ": " + await e.dataTransfer.files[0].text(); };
  </script>`;

function serve() {
  const video = readFileSync(VIDEO);
  const server = createServer((request, response) => {
    const html = (text) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(text);
    };
    const other = `http://localhost:${server.address().port}`;
    if (request.url === "/video.mp4") {
      response.setHeader("content-type", "video/mp4");
      return response.end(video);
    }
    if (request.url === "/video")
      return html("<title>Video</title><video src=/video.mp4 muted autoplay loop>");
    if (request.url === "/inside") return html("<title>Inside</title><p>Another site</p>");
    if (request.url === "/around")
      return html(`<title>Around</title><p>One site</p><iframe src="${other}/inside"></iframe>`);
    if (request.url === "/second") return html("<title>Second</title><h1>Second</h1>");
    return html(PAGE);
  });
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () =>
      done({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    ),
  );
}

part(
  "engine parts",
  async ({ run, ui, step }) => {
    const own = await serve();
    const page = () => ui.page();
    const processes = async () =>
      JSON.parse(
        await powershell([
          "-File",
          join(import.meta.dirname, "processes.ps1"),
          "-ProcessId",
          String(run.app.pid),
        ]),
      );
    const open = async (path) => {
      await ui.go(own.url + path);
      return run.app.page((p) => p.url() === own.url + path, path);
    };
    const engines = (all) => all.filter((p) => p.type);

    try {
      await step("no process that touches a page has the person's rights", async () => {
        await run.start({ agent: false });
        await run.app.openSample();
        await open("/around");
        const all = engines(await processes());
        for (const p of all) {
          const level = LEVELS[p.level] ?? p.level;
          console.log(
            [
              p.type,
              p.part,
              p.sandbox,
              level,
              `restricted ${p.restricted}`,
              `container ${p.container}`,
            ].join(" | "),
          );
        }
        assert.ok(
          all.every((p) => !p.open),
          "nothing was started without a sandbox",
        );
        const pages = all.filter((p) => p.type === "renderer");
        assert.ok(pages.length >= 2, "the interface and the page have a process each");
        for (const p of pages)
          assert.ok(p.level >= 0 && p.level <= 4096, `a page's process is ${p.level}`);
        const card = all.filter((p) => p.type === "gpu-process");
        assert.ok(
          card.length && card.every((p) => p.level >= 0 && p.level <= 4096),
          "the graphics process",
        );
      });

      await step("a frame of another site has a process of its own", async () => {
        const folder = join(run.data, "pages");
        const { webSocketDebuggerUrl } = (await targets(folder)).find(
          (t) => t.url === `${own.url}/around`,
        );
        const frames = await fetch(
          webSocketDebuggerUrl.replace(/^ws(.*)\/devtools.*/, "http$1/json/list"),
        ).then((r) => r.json());
        const inside = frames.find((t) => t.url.endsWith("/inside"));
        assert.equal(inside?.type, "iframe", "it is drawn outside its page's process");
      });

      await step("back and forward lead through a tab's pages", async () => {
        await open("/first");
        await open("/second");
        await ui.button("Back").first().click();
        await run.app.page((p) => p.url() === `${own.url}/first`, "the page before");
        await ui.button("Forward").first().click();
        await run.app.page((p) => p.url() === `${own.url}/second`, "the page after it");
      });

      await step("a file is chosen in Windows' own dialog, and only that one is read", async () => {
        const file = join(run.root, "tide table.txt");
        writeFileSync(file, "High water at six");
        const there = await open("/files");
        await there.locator("#pick").evaluate((e) => e.getBoundingClientRect().width);
        // Asked with nobody listening for it, or the driver would answer in the person's place.
        const session = await there.context().newCDPSession(there);
        await session.send("Runtime.evaluate", { expression: "pick.click()", userGesture: true });
        await powershell([
          "-File",
          join(import.meta.dirname, "dialog.ps1"),
          "-ProcessId",
          String(run.app.pid),
          "-File",
          file,
          "-Below",
        ]);
        await until(
          async () =>
            (await there.locator("#picked").textContent()) === "tide table.txt: High water at six",
          "the chosen file",
        );
      });

      await step("a file dropped on a page arrives there, and Nagi stays where it is", async () => {
        const file = join(run.root, "tide table.txt");
        const there = await run.app.page((p) => p.url() === `${own.url}/files`, "the page");
        const box = await there.locator("#drop").boundingBox();
        const session = await there.context().newCDPSession(there);
        const at = {
          x: box.x + 40,
          y: box.y + 40,
          data: { items: [], files: [file], dragOperationsMask: 1 },
        };
        for (const type of ["dragEnter", "dragOver", "drop"])
          await session.send("Input.dispatchDragEvent", { type, ...at });
        await until(
          async () =>
            (await there.locator("#drop").textContent()) === "tide table.txt: High water at six",
          "the dropped file",
        );
        assert.equal(there.url(), `${own.url}/files`);
      });

      await step("H.264 and AAC play", async (t) => {
        const there = await open("/video");
        const missing = await there.evaluate(() => {
          const video = document.querySelector("video");
          return [
            !video.canPlayType('video/mp4; codecs="avc1.42C01E"') && "H.264",
            !video.canPlayType('audio/mp4; codecs="mp4a.40.2"') && "AAC",
          ].filter(Boolean);
        });
        if (missing.length) return t.skip(`The engine cannot play ${missing.join(" and ")}.`);
        const seen = await until(
          () =>
            there.evaluate(() => {
              const v = document.querySelector("video");
              return (
                v.currentTime > 0.3 &&
                v.webkitAudioDecodedByteCount > 0 && [
                  v.videoWidth,
                  v.videoHeight,
                  v.webkitVideoDecodedByteCount,
                  v.webkitAudioDecodedByteCount,
                ]
              );
            }),
          "picture and sound",
        );
        console.log("picture, bytes of picture and of sound:", seen.join(" "));
      });

      await step("printing a page asks how, and can be called off", async () => {
        const there = await open("/print");
        const folder = join(run.data, "pages");
        const session = await there.context().newCDPSession(there);
        session
          .send("Runtime.evaluate", {
            expression: "setTimeout(() => print(), 50)",
            userGesture: true,
          })
          .catch(() => {});
        const asked = await until(async () => {
          const port = new URL(
            (await targets(folder)).find((t) => t.url === `${own.url}/print`).webSocketDebuggerUrl,
          ).host;
          const all = await (await fetch(`http://${port}/json/list`)).json();
          return all.find((t) => /^(chrome|edge):\/\/print/.test(t.url));
        }, "the print window");
        console.log("print:", asked.type, asked.url);
        await run.shot("print");
        const host = new URL(asked.webSocketDebuggerUrl).host;
        await fetch(`http://${host}/json/close/${asked.id}`);
      });

      await step("a lost graphics process is replaced, and pages go on", async () => {
        const there = await open("/graphics");
        await there.evaluate(() => {
          window.kept = 7;
        });
        const cards = engines(await processes()).filter((p) => p.type === "gpu-process");
        assert.ok(cards.length);
        // These are the children of the program under test, found by its own number.
        for (const { id } of cards)
          execFileSync("taskkill", ["/F", "/PID", String(id)], { stdio: "ignore" });
        await until(
          async () => {
            const now = engines(await processes()).filter((p) => p.type === "gpu-process");
            return now.length > 0 && now.every((p) => !cards.some((c) => c.id === p.id));
          },
          "another graphics process",
          40_000,
        );
        await sleep(500);
        assert.equal(await there.evaluate(() => window.kept), 7, "the page was not loaded again");
        assert.equal(await page().evaluate(() => 1 + 1), 2);
        await run.shot("after the graphics process");
      });

      await step("a page that crashes says so, and comes back when asked", async () => {
        const there = await open("/crash");
        const session = await there.context().newCDPSession(there);
        session.send("Page.crash").catch(() => {});
        const again = page()
          .getByRole("button", { name: /^(Reload|Try again|Load it again)/ })
          .first();
        await page()
          .getByText(/stopped working/)
          .first()
          .waitFor();
        await run.shot("a crashed page");
        await again.click();
        // Asked of the engine: a connection from before the crash never hears of the page again.
        await until(async () => {
          const all = await targets(join(run.data, "pages"));
          return all.some((t) => t.url === `${own.url}/crash` && t.title === "Parts");
        }, "the page again");
        await page()
          .getByText(/stopped working/)
          .first()
          .waitFor({ state: "hidden" });
      });

      await step("nothing is left behind when Nagi is ended", async () => {
        const all = await processes();
        await run.kill();
        const left = async () => {
          const ids = all.map((p) => p.id).join(",");
          const out = await powershell([
            "-Command",
            // Windows lists one that has ended until its last read of a busy disk is through.
            `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | Where-Object { -not $_.HasExited } | ForEach-Object Id; exit 0`,
          ]);
          return out ? out.split(/\s+/) : [];
        };
        const from = Date.now();
        const names = new Map(all.map((p) => [String(p.id), `${p.name} ${p.type} ${p.part}`]));
        await until(
          async () => {
            const ids = await left();
            if (ids.length)
              console.log(`still there: ${ids.map((id) => names.get(id)).join(", ")}`);
            return ids.length === 0;
          },
          "every process to end",
          60_000,
        );
        console.log(
          `all ${all.length} had ended ${Date.now() - from} ms after Nagi and its folder were free`,
        );
      });
    } finally {
      own.close();
    }
  },
  { inOrder: false },
);

// Run CEF's bootstrap + cefsimple.dll on the files that sdk.mjs just prepared.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [program, samples] = process.argv.slice(2);
const types = {
  "h264.mp4": "video/mp4",
  "vp9.webm": "video/webm",
  "av1.webm": "video/webm",
  "aac.m4a": "audio/mp4",
  "opus.webm": "audio/webm",
  "mp3.mp3": "audio/mpeg",
};

// Runs in the page. Require playback through the end and decoded frames or PCM.
async function play(clips) {
  const context = new AudioContext();
  await context.resume();
  for (const [name, url] of Object.entries(clips)) {
    const video = url.startsWith("data:video/");
    const element = document.createElement(video ? "video" : "audio");
    document.body.append(element);
    let peak = 0;
    let timer;
    if (!video) {
      const analyser = context.createAnalyser();
      context.createMediaElementSource(element).connect(analyser).connect(context.destination);
      const data = new Float32Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        peak = Math.max(peak, ...data);
      }, 20);
    }
    try {
      await new Promise((resolve, reject) => {
        element.onended = resolve;
        element.onerror = () => reject(new Error(element.error.message));
        element.src = url;
        element.play().catch(reject);
      });
      const decoded = video ? element.getVideoPlaybackQuality().totalVideoFrames : peak;
      const time = Number(element.currentTime.toFixed(3));
      if (!(element.currentTime > 0.8 && decoded > 0)) throw new Error("No decoded output");
      await fetch(location.href, { method: "POST", body: JSON.stringify({ name, time, decoded }) });
    } catch (error) {
      await fetch(location.href, {
        method: "POST",
        body: JSON.stringify({ name, error: String(error) }),
      });
    } finally {
      clearInterval(timer);
      element.remove();
    }
  }
  await context.close();
}

const clips = {};
for (const [name, type] of Object.entries(types)) {
  const data = await readFile(join(samples, name));
  clips[name] = `data:${type};base64,${data.toString("base64")}`;
}
const path = `/${randomUUID()}`;
const pending = new Set(Object.keys(clips));
const failures = [];
const result = Promise.withResolvers();
const server = createServer(async (request, response) => {
  if (request.url !== path) return response.writeHead(404).end();
  if (request.method === "GET") {
    response.setHeader("Content-Type", "text/html");
    response.end(`<!doctype html><body><script>(${play})(${JSON.stringify(clips)})</script>`);
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  response.end();
  const report = JSON.parse(body);
  console.log(report);
  if (!pending.delete(report.name) || !(report.decoded > 0)) failures.push(report.name);
  if (!pending.size) result.resolve();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const profile = await mkdtemp(join(tmpdir(), "cef-media-"));
const url = `http://127.0.0.1:${server.address().port}${path}`;
const cef = process.platform === "win32";
const browser = spawn(
  program,
  [
    `--user-data-dir=${profile}`,
    "--autoplay-policy=no-user-gesture-required",
    "--disable-accelerated-video-decode",
    "--mute-audio",
    ...(cef ? [`--url=${url}`] : ["--headless", url]),
  ],
  { stdio: "inherit" },
);
browser.on("error", result.reject);
browser.on("exit", (code) => result.reject(new Error(`Exited early (${code})`)));
const timeout = setTimeout(() => result.reject(new Error(`Missing ${[...pending]}`)), 60000);
try {
  await result.promise;
  if (cef && browser.pid) {
    const script = join(import.meta.dirname, "../../tests/desktop/processes.ps1");
    const raw = execFileSync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-ProcessId", String(browser.pid)],
      { encoding: "utf8" },
    );
    const list = JSON.parse(raw);
    const all = Array.isArray(list) ? list : [list];
    const engines = all.filter((p) => p.type);
    for (const p of engines) {
      console.log(
        `sandbox: ${p.type} part=${p.part} sandbox=${p.sandbox} level=${p.level} open=${p.open}`,
      );
    }
    if (!engines.every((p) => !p.open)) throw new Error("A child process ran with --no-sandbox");
    const renderers = engines.filter((p) => p.type === "renderer");
    if (!renderers.length || !renderers.every((p) => p.level >= 0 && p.level <= 4096)) {
      throw new Error(`Renderer sandbox check failed: ${JSON.stringify(renderers)}`);
    }
  }
  if (failures.length) throw new Error(`Playback failed for ${failures}`);
} finally {
  clearTimeout(timeout);
  server.closeAllConnections();
  server.close();
  if (browser.exitCode === null && browser.pid) {
    const exited = once(browser, "exit");
    if (cef) spawn("taskkill", ["/pid", String(browser.pid), "/T", "/F"]);
    else browser.kill();
    await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10 });
}

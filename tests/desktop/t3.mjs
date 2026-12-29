// Build as a service of Nagi's: what reaches it and what does not, how Nagi talks to a
// conversation in it, and how it ends. It needs the service (`vendor/t3code/build.mjs`), or its
// folder in NAGI_BUILD_DIR.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

/** The process that listens there. */
const listener = (port) => {
  const ask = `(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Ignore).OwningProcess`;
  const said = spawnSync("powershell", ["-NoProfile", "-Command", ask], { encoding: "utf8" });
  return Number(said.stdout.trim().split(/\s+/)[0]) || null;
};

part("t3", async ({ run, ui, step }) => {
  const b = build(run);
  let project;
  let id;
  const port = () => JSON.parse(readFileSync(join(run.data, "build/nagi.json"), "utf8")).port;
  const start = (message, more = {}) =>
    run.app.invoke("t3_start", {
      ...{ workspaceId: project.id, title: null, message, attachments: [], model: null },
      ...{ permissions: "full", place: "project" },
      ...more,
    });
  const add = (message, attachments = []) =>
    run.app.invoke("t3_add", { threadId: id, message, attachments });
  const prompts = (count) =>
    until(() => b.agent("prompt").length >= count, `prompt ${count}`, 90_000);
  /** The status and body of a request with exactly these headers. */
  const knock = (path, headers = {}, method = "GET", body = "") =>
    new Promise((done, fail) => {
      const options = { host: "127.0.0.1", port: port(), path, method, headers };
      const asked = request(options, (answer) => {
        let text = "";
        answer.on("data", (chunk) => {
          text += chunk;
        });
        answer.on("end", () => done({ status: answer.statusCode, text }));
      });
      asked.on("upgrade", (_, socket) => {
        socket.destroy();
        done({ status: 101, text: "" });
      });
      asked.on("error", fail);
      asked.end(body);
    });

  await step(
    "a conversation starts without Build on screen, with files the agent can read",
    async () => {
      await b.start();
      await run.app.openSample();
      project = (await run.app.invoke("workspace_list")).find((one) => one.path);
      const text = "The harbour gauge reads 2.4 m.";
      id = await start("read files", {
        attachments: [{ name: "gauge.md", mime: "text/markdown", text }],
      });
      await b.thread(id, (one) => one.state === "done");
      assert.deepEqual(b.agent("read")[0].read, [text]);
    },
  );

  await step("neither the agent nor a terminal has a secret of Nagi's", async () => {
    await add("env");
    await prompts(2);
    const { names } = await until(() => b.agent("env")[0], "the agent's environment");
    const secrets = names.filter((name) => /SECRET|TOKEN|BOOTSTRAP|DEVTOOLS|PASS/i.test(name));
    assert.deepEqual(secrets, []);
    await ui.layout("Build").click();
    await run.app.invoke("t3_go", { threadId: id });
    const page = await b.shown();
    await until(() => page.url().includes(id), "the conversation on screen");
    await page
      .getByRole("button", { name: /terminal/i })
      .first()
      .click();
    const terminal = page.locator(".xterm, [data-terminal], canvas").first();
    await terminal.waitFor();
    await terminal.click();
    await page.waitForTimeout(3_000);
    await page.keyboard.type("cmd /c set > seen.txt\n");
    const seen = join(project.path, "seen.txt");
    await until(
      () => existsSync(seen) && readFileSync(seen).length > 200,
      "the terminal to answer",
      90_000,
    );
    await run.shot("terminal");
    const bytes = readFileSync(seen);
    const all = bytes.toString(bytes[1] === 0 || bytes[0] === 0xff ? "utf16le" : "utf8");
    assert.match(all, /Path=/i);
    const found = all.split(/\r?\n/).map((line) => line.split("=")[0]);
    assert.deepEqual(
      found.filter((name) => /^(NAGI|T3|VITE).*(SECRET|TOKEN|BOOTSTRAP)/i.test(name)),
      [],
    );
  });

  await step("a website gets nothing from the service", async () => {
    const own = `127.0.0.1:${port()}`;
    assert.equal((await knock("/", { host: own })).status, 200);
    for (const headers of [
      { host: `localhost.example.com:${port()}` },
      { host: "example.com" },
      { host: own, origin: "https://example.com" },
      { host: own, origin: "http://127.0.0.1:9" },
      { host: own, origin: "null" },
      { host: own, "sec-fetch-site": "cross-site" },
      { host: own, "sec-fetch-site": "same-site" },
    ]) {
      for (const path of [
        "/",
        "/api/nagi/state",
        "/api/nagi/changes",
        "/.well-known/t3/environment",
      ]) {
        const { status, text } = await knock(path, headers);
        assert.deepEqual([status, text], [403, ""], `${path} ${JSON.stringify(headers)}`);
      }
    }
    for (const origin of ["https://example.com", "http://127.0.0.1:9"]) {
      const socket = {
        ...{ host: own, origin, connection: "Upgrade", upgrade: "websocket" },
        ...{ "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" },
      };
      assert.equal((await knock("/ws", socket)).status, 403, origin);
    }
    // Without Nagi's secret, or without the page's session, from the PC itself.
    const json = { host: own, "content-type": "application/json" };
    assert.equal((await knock("/api/nagi/state", json)).status, 404);
    assert.equal(
      (await knock("/api/nagi/state", { ...json, "x-nagi-secret": "0".repeat(64) })).status,
      404,
    );
    // Nobody but Nagi answers what an agent asks.
    const yes = JSON.stringify({ threadId: id, requestId: "x", allow: true });
    assert.equal((await knock("/api/nagi/answer", json, "POST", yes)).status, 404);
    const asked = { threadId: id, turn: null, where: "here", want: "before" };
    const changes = await knock("/api/nagi/changes", json, "POST", JSON.stringify(asked));
    assert.equal(changes.status, 404);
  });

  await step("nor does one that is open in a tab", async () => {
    const seen = [];
    const site = createServer((asked, answer) => {
      if (asked.method === "POST") {
        asked.on("data", (chunk) => seen.push(String(chunk)));
        return asked.on("end", () => answer.end());
      }
      answer.setHeader("content-type", "text/html");
      return answer.end(`<title>Probe</title><script>
        const at = "127.0.0.1:${port()}";
        const tries = {
          read: fetch("http://" + at + "/api/nagi/state").then((r) => r.text()),
          blind: fetch("http://" + at + "/", { mode: "no-cors" }).then((r) => r.type),
          socket: new Promise((ok, no) => {
            const ws = new WebSocket("ws://" + at + "/ws");
            ws.onopen = () => ok("open"); ws.onerror = () => no("closed");
          }),
          bridge: Promise.resolve(String(window.__nagi ?? window.__nagiLook)),
        };
        (async () => {
          const out = {};
          for (const [name, one] of Object.entries(tries)) out[name] = await one.catch(() => "refused");
          fetch("/", { method: "POST", body: JSON.stringify(out) });
        })();
      </script>`);
    });
    await new Promise((ready) => site.listen(0, "127.0.0.1", ready));
    try {
      const url = `http://127.0.0.1:${site.address().port}/`;
      // As a link in a conversation does: it opens in a tab.
      await (await b.page()).evaluate((there) => void window.open(there), url);
      const found = JSON.parse(await until(() => seen[0], "the website's report", 40_000));
      assert.equal(found.read, "refused");
      assert.equal(found.socket, "refused");
      assert.equal(found.bridge, "undefined");
      assert.ok(["refused", "opaque"].includes(found.blind), found.blind);
    } finally {
      site.close();
    }
  });

  await step("an agent asks Nagi's Research with its tool", async () => {
    await run.app.invoke("t3_go", { threadId: id });
    await add("research");
    const { names } = await until(() => b.agent("servers")[0], "the agent's tools");
    assert.ok(names.includes("nagi"), names.join());
    const tools = await until(() => b.agent("tools")[0], "the list of Nagi's tools");
    assert.ok(tools.names.includes("research"), tools.names.join());
    await b.thread(id, (one) => one.state === "done");
  });

  await step("a message can be added while it works, and Stop ends it", async () => {
    const before = b.agent("prompt").length;
    await add("hold");
    await prompts(before + 1);
    await b.thread(id, (one) => one.state === "working");
    await add("and then write later.md");
    await run.app.invoke("t3_stop", { threadId: id });
    await until(() => b.agent("stopped").length > 0, "the agent to stop");
    await b.thread(id, (one) => one.state !== "working");
  });

  await step("a service that ends comes back by itself, with its conversations", async () => {
    const pid = listener(port());
    process.kill(pid);
    await until(async () => {
      if ((await run.app.invoke("t3_status")).state !== "ready") return false;
      return ![null, pid].includes(listener(port()));
    }, "the service to be back");
    await b.thread(id);
    // The link before opened in Browse.
    await ui.layout("Build").click();
    const page = await b.shown();
    await until(
      () =>
        page.evaluate(
          () => typeof window.__nagi === "object" && document.body.textContent.length > 50,
        ),
      "the page to be back",
    );
  });

  await step("nothing of it goes on after Nagi", async () => {
    const pid = listener(port());
    const alive = (one) => {
      try {
        return process.kill(one, 0);
      } catch {
        return false;
      }
    };
    const agents = b
      .agent("started")
      .map((one) => one.pid)
      .filter(Boolean);
    assert.ok(alive(pid));
    await run.app.close();
    await until(
      () => !alive(pid) && !agents.some(alive),
      "the service and its agents to end",
      15_000,
    );
  });
});

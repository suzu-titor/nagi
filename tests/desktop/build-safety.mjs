// Build's service from the outside: what another website, another program on this PC and another
// PC get from it, and what its agents and its page may see. It needs the service, see build.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { connect as dial } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";

needsBuild();

part("build-safety", async ({ run, docs, ui, step }) => {
  const b = build(run);
  let port;
  const own = () => `http://127.0.0.1:${port}`;

  /** A bare request, which may lie about where it comes from. Gives the status and the body. */
  const ask = (path, { headers = {}, method = "GET", body } = {}) =>
    new Promise((done, fail) => {
      const to = { host: "127.0.0.1", port, path, method, headers, timeout: 10_000 };
      const call = request(to, (answer) => {
        let text = "";
        answer.on("data", (chunk) => {
          text += chunk;
        });
        answer.on("end", () => done({ status: answer.statusCode, text }));
      });
      call.on("upgrade", (answer, socket) => {
        socket.destroy();
        done({ status: answer.statusCode, text: "upgraded" });
      });
      call.on("timeout", () => call.destroy(new Error("no answer")));
      call.on("error", fail);
      call.end(body);
    });
  const socket = (headers = {}) =>
    ask("/ws", {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "bmFnaSBuYWdpIG5hZ2kgbg==",
        ...headers,
      },
    });

  await step("it answers on this PC only", async () => {
    await b.start();
    await run.app.openSample();
    assert.equal((await run.app.invoke("t3_ensure")).state, "ready");
    port = JSON.parse(readFileSync(join(run.data, "build/nagi.json"), "utf8")).port;
    assert.equal((await ask("/")).status, 200);
    const others = Object.values(networkInterfaces())
      .flat()
      .filter((one) => one.family === "IPv4" && !one.internal);
    for (const { address } of others) {
      const answered = await new Promise((done) => {
        const line = dial({ host: address, port, timeout: 3000 });
        line.on("connect", () => done(true));
        for (const end of ["error", "timeout"]) line.on(end, () => done(false));
        line.on("close", () => done(false));
        setTimeout(() => line.destroy(), 3500).unref();
      });
      assert.equal(answered, false, "another PC on the network reaches it");
    }
  });

  await step("a website that gives its own name to this PC gets nothing", async () => {
    for (const path of ["/", "/api/nagi/state", "/api/auth/session", "/.well-known/t3/environment"])
      for (const headers of [
        { host: "evil.example" },
        { host: `evil.example:${port}` },
        { origin: "https://evil.example" },
        { origin: "null" },
        { origin: "http://127.0.0.1:1" },
        { "sec-fetch-site": "cross-site" },
        { "sec-fetch-site": "same-site" },
      ]) {
        const { status, text } = await ask(path, { headers });
        assert.deepEqual([status, text], [403, ""], `${path} ${JSON.stringify(headers)}`);
      }
    const foreign = await socket({ origin: "https://evil.example" });
    assert.notEqual(foreign.status, 101, "a website opened a line to it");
  });

  await step("without a sign-in or the secret there is nothing to have", async () => {
    const line = await socket();
    assert.notEqual(line.status, 101, "a program without a sign-in opened a line to it");
    const json = { "content-type": "application/json" };
    for (const path of ["project", "launch", "thread", "import"]) {
      for (const secret of [undefined, "", "0".repeat(64)]) {
        const headers = secret === undefined ? json : { ...json, "x-nagi-secret": secret };
        const to = { method: "POST", headers, body: "{}" };
        assert.equal((await ask(`/api/nagi/${path}`, to)).status, 404, path);
      }
    }
    assert.equal((await ask("/api/nagi/state")).status, 404);
  });

  await step("a page in a tab cannot read it, frame it or start anything in it", async () => {
    await ui.go(docs.ferry);
    const web = await run.app.page((tab) => tab.url() === docs.ferry, "the page in its tab");
    const got = await web.evaluate(async (at) => {
      const tried = {};
      tried.read = await fetch(at).then(
        (r) => r.text(),
        () => "refused",
      );
      tried.start = await fetch(`${at}/api/nagi/launch`, { method: "POST", body: "{}" }).then(
        (r) => r.status,
        () => "refused",
      );
      tried.line = await new Promise((done) => {
        const line = new WebSocket(`${at.replace("http", "ws")}/ws`);
        line.onopen = () => done("open");
        line.onerror = () => done("refused");
      });
      return tried;
    }, own());
    assert.deepEqual(got, { read: "refused", start: "refused", line: "refused" });
  });

  await step("its page has no way into Nagi, and stays where it is", async () => {
    await run.app.invoke("t3_threads");
    await ui.layout("Build").click();
    const page = await b.page();
    await page.waitForFunction(() => !!window.__nagi, null, { timeout: 60_000 });
    const reach = await page.evaluate(async () => {
      const core = window.__TAURI_INTERNALS__;
      if (!core?.invoke) return "none";
      const call = (name) =>
        Promise.race([
          core.invoke(name).then(
            () => "answered",
            () => "refused",
          ),
          new Promise((done) => setTimeout(done, 3000, "silent")),
        ]);
      return Promise.all(["workspace_list", "settings_load", "history_list"].map(call));
    });
    if (reach !== "none") assert.ok(!reach.includes("answered"), JSON.stringify(reach));
    assert.equal(new URL(page.url()).hash, "", "the sign-in stayed in the address");
    await page.evaluate((to) => {
      location.href = to;
    }, docs.ferry);
    await page.waitForTimeout(1500);
    assert.equal(new URL(page.url()).origin, own());
    await run.shot("Build stays");
  });

  await step("an agent sees neither secret, and the log keeps none", async () => {
    const { id } = (await run.app.invoke("workspace_list"))[0];
    const start = { workspaceId: id, title: "What it sees", message: "env", attachments: [] };
    const thread = await run.app.invoke("t3_start", {
      ...start,
      ...{ model: null, permissions: null, place: null },
    });
    await b.thread(thread, (one) => one.state === "done");
    const [{ names }] = b.agent("env");
    const secret = names.filter((name) => /SECRET|TOKEN|NAGI_RESEARCH|NAGI_PROGRAM/i.test(name));
    assert.deepEqual(secret, []);
    for (const file of ["build/server.log", "build/nagi.json"]) {
      const path = join(run.data, file);
      if (!existsSync(path)) continue;
      assert.doesNotMatch(readFileSync(path, "utf8"), /[0-9a-f]{64}/, `a secret is in ${file}`);
    }
  });
});

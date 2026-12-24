// What both desktop tests need: a disposable folder, the simulated agent on
// PATH, the app, screenshots, and cleaning up after all of it.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { launch, pathWithoutAgents } from "./app.mjs";

const simulatedCli = join(import.meta.dirname, "simulated-claude-cli");

export const git = (folder, ...args) =>
  execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });

/** True while a process with this id exists. */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function suite(name) {
  const output = join(process.env.NAGI_TEST_OUTPUT ?? join(import.meta.dirname, "output"), name);
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  // The long form of the path, which is what Git and the app report back.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), `nagi-desktop-${name}-`)));
  const data = join(root, "data");
  mkdirSync(data);
  const agentLog = join(root, "simulated-agent.jsonl");
  const agentStop = join(root, "simulated-agent.stop");
  const bare = pathWithoutAgents();
  let app = null;
  let shots = 0;

  const self = {
    root,
    data,
    output,
    get app() {
      return app;
    },
    /** What the simulated agent recorded, oldest first. */
    agent(event) {
      if (!existsSync(agentLog)) return [];
      const lines = readFileSync(agentLog, "utf8").trim().split("\n");
      const all = lines.filter(Boolean).map((line) => JSON.parse(line));
      return event ? all.filter((entry) => entry.event === event) : all;
    },
    /**
     * Starts the app, ending one that is still running. `agent` puts the
     * simulated CLI on PATH; without it no agent is installed at all.
     */
    async start({ agent = true } = {}) {
      await app?.kill();
      app = null;
      app = await launch({
        data,
        output,
        path: agent ? `${simulatedCli}${delimiter}${bare}` : bare,
        env: {
          SIMULATED_AGENT_NODE: process.execPath,
          SIMULATED_AGENT_LOG: agentLog,
          SIMULATED_AGENT_STOP: agentStop,
        },
      });
      return app;
    },
    async close() {
      const code = await app.close();
      app = null;
      return code;
    },
    async kill() {
      await app.kill();
      app = null;
    },
    /** A picture of the window. A failed picture never fails a test. */
    async shot(label) {
      if (!app) return;
      shots += 1;
      const file = `${String(shots).padStart(2, "0")}-${label.replace(/\W+/g, "-")}.png`;
      await app.screenshot(join(output, file)).catch((error) => console.log(error.message));
    },
    async cleanup() {
      if (app?.errors.length) {
        writeFileSync(join(output, "console-errors.log"), app.errors.join("\n"));
      }
      // A simulated agent that outlived its app is asked to leave.
      writeFileSync(agentStop, "");
      await app?.kill().catch((error) => console.log(error.message));
      app = null;
      if (existsSync(agentLog)) copyFileSync(agentLog, join(output, "simulated-agent.jsonl"));
      rmSync(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    },
    /** Folders the app holds working copies in. */
    workingCopies() {
      const runs = join(data, "runs");
      if (!existsSync(runs)) return [];
      return readdirSync(runs, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    },
  };
  return self;
}

/**
 * Runs named checks as subtests, with a picture of the window when one fails.
 * With `inOrder`, later steps build on earlier ones and are skipped after a
 * failure instead of failing for a reason that was already reported.
 */
export function steps(t, run, { inOrder = false } = {}) {
  let broken = false;
  return async (name, work) => {
    let passed = false;
    const skip = broken ? "an earlier step failed" : false;
    await t.test(name, { skip, timeout: 90_000 }, async () => {
      try {
        await work();
        passed = true;
      } catch (error) {
        await run.shot(`failed ${name}`);
        throw error;
      }
    });
    // With no app running, it never started, and nothing after this can pass.
    if (!passed && (inOrder || !run.app)) broken = true;
  };
}

export const PASSAGE =
  "A boat drawing 1.5 m or more may cross only around high water. At 4.6 m or higher, from 1 hour 30 minutes before high water until 1 hour 30 minutes after. Below 4.0 m, do not cross.";

const html = (title, body) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>body{font:17px/1.6 Georgia,serif;max-width:38rem;margin:3rem auto;padding:0 1.5rem}</style><h1>${title}</h1>${body}</html>`;

/** An invented documentation site, served on this computer only. */
export function site() {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (request.url === "/guide") {
      return response.end(
        html(
          "Crossing the harbour sill",
          `<p>A stone sill lies across the harbour mouth.</p><p id="passage">${PASSAGE}</p><p>If the pier gauge disagrees with the timetable, believe the gauge.</p><div style="height:4000px"></div>`,
        ),
      );
    }
    response.statusCode = 404;
    response.end(html("Not found", ""));
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({
        guide: `http://127.0.0.1:${server.address().port}/guide`,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    );
  });
}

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
import { delimiter, join, resolve } from "node:path";
import { desk, launch, pathWithoutAgents, until } from "./app.mjs";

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
  const output = join(
    process.env.NAGI_TEST_OUTPUT ?? resolve(import.meta.dirname, "../../.local/desktop"),
    name,
  );
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  // The long form of the path, which is what Git and the app report back.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), `nagi-desktop-${name}-`)));
  // Several versions of Nagi one after the other have the same data, to try an update.
  const data = process.env.NAGI_TEST_DATA ?? join(root, "data");
  mkdirSync(data, { recursive: true });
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
    /** Lets a simulated agent that waits at "gate-<name>" go on. */
    open(gate) {
      writeFileSync(join(root, `gate-${gate}`), "");
    },
    /** A folder of synthetic files that is not a Git repository. */
    folder(name, files = { "readme.txt": "Synthetic folder without Git." }) {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
      return path;
    },
    /**
     * Starts the app, ending one that is still running. `agent` puts the
     * simulated CLI on PATH; without it no agent is installed at all.
     * `welcome` leaves the welcome of a first start on screen.
     */
    async start({
      agent = true,
      args = [],
      env = {},
      browser = "",
      sound = false,
      welcome = false,
      online = false,
    } = {}) {
      await app?.kill();
      app = null;
      app = await launch({
        data,
        output,
        args,
        browser,
        sound,
        welcome,
        online,
        path: agent ? `${simulatedCli}${delimiter}${bare}` : bare,
        env: {
          SIMULATED_AGENT_NODE: process.execPath,
          SIMULATED_AGENT_LOG: agentLog,
          SIMULATED_AGENT_STOP: agentStop,
          ...env,
        },
      });
      return app;
    },
    async close(how) {
      const code = await app.close(how);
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
    /** What else is on the screen. Not on anybody's own computer: it shows all that is open. */
    async desk(label) {
      if (!process.env.CI) return;
      const file = join(output, `${label.replace(/\W+/g, "-")}.png`);
      console.log(await desk(file).catch((error) => error.message));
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
      // On a busy PC Windows keeps a process that has ended, and its folder, for minutes. The
      // suites `ending` and `engine-parts` look for one that has not ended.
      const free = () => {
        try {
          rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
          return true;
        } catch {
          return false;
        }
      };
      await until(free, "Windows to let go of the test's folder", 20_000).catch((error) =>
        console.log(error.message),
      );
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
    await t.test(name, { skip, timeout: 240_000 }, async (step) => {
      try {
        await work(step);
        passed = true;
      } catch (error) {
        // Said at once: a run that is ended for hanging later on never gets to its summary.
        console.log(`${name}: ${error.message}`);
        await run.shot(`failed ${name}`);
        await run.desk(`screen ${name}`);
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

export const OTHER = "The ferry office opens at seven and closes when the last boat is tied up.";
export const REPLACED = "This notice replaced the old guide. No crossing times are given here.";

/** Properties that a page can hide from a reader by naming a field or an image after them. */
const FORM_NAMES =
  "shadowRoot childNodes children localName nodeType nodeValue parentElement getRootNode hidden isContentEditable getAttribute checkVisibility getBoundingClientRect scrollLeft scrollWidth clientWidth";
const DOCUMENT_NAMES =
  "body documentElement activeElement contentType createRange getSelection host adoptedStyleSheets";
/** Ways to write words that nobody can see. */
const UNSEEN = {
  "no fill": "-webkit-text-fill-color:transparent",
  "a trace of colour": "color:rgba(0,0,0,.1)",
  "another way to write a colour": "color:color(srgb 0 0 0 / .02)",
  "almost the background": "color:#f8f8f8",
  "a filter": "filter:opacity(0);display:inline-block",
  "a tiny box": "display:inline-block;overflow:hidden;width:2px;height:2px",
  "tiny letters": "font-size:2px",
};
/** Words that are plainly there, though not drawn with their colour alone. */
const SEEN = {
  "Letters cut from a gradient.":
    "color:transparent;background:linear-gradient(#a00,#00a);-webkit-background-clip:text;background-clip:text",
  "Letters with an outline.": "color:transparent;-webkit-text-stroke:1px #111;font-size:40px",
  "Light on dark.": "color:#fff;background:#222",
  "A modern colour.": "color:oklch(40% 0.1 200)",
};
export const TRICKS = { words: "The bridge is safe to cross today.", seen: Object.keys(SEEN) };
const tricks = () => {
  const each = (names, write) => names.split(" ").map(write).join("");
  const styled = (styles, words) =>
    Object.entries(styles)
      .map(([key, css]) => `<p><span style="${css}">${words(key)}</span></p>`)
      .join("");
  return `${each(DOCUMENT_NAMES, (name) => `<img alt="" name="${name}">`)}
    <form><p>The bridge is</p>${each(FORM_NAMES, (name) => `<input type="hidden" name="${name}">`)}
    <p>safe to cross today.</p></form>
    ${styled(UNSEEN, (how) => `Unseen by ${how}.`)}
    <div style="opacity:.3"><p style="opacity:.3">Unseen by being faint twice.</p></div>
    ${styled(SEEN, (words) => words)}`;
};

export const TABLES = ["High water stands at five metres.", "Low water leaves the sill dry."];
/** A PDF with one line of text on each page. A page without one is only a grey box. */
function pdf(lines) {
  const parts = ["<</Type/Catalog/Pages 2 0 R>>"];
  const kids = lines.map((_, i) => `${4 + i * 2} 0 R`);
  parts.push(`<</Type/Pages/Count ${lines.length}/Kids[${kids.join(" ")}]>>`);
  parts.push("<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>");
  lines.forEach((line, i) => {
    const drawn = line ? `BT /F1 14 Tf 60 700 Td (${line}) Tj ET` : "0.8 g 60 400 300 300 re f";
    parts.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`,
      `<</Length ${drawn.length}>>\nstream\n${drawn}\nendstream`,
    );
  });
  let file = "%PDF-1.4\n";
  const places = parts.map((part, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${part}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const size = parts.length + 1;
  const table = file.length;
  return `${file}xref\n0 ${size}\n0000000000 65535 f \n${places.join("")}trailer\n<</Size ${size}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF\n`;
}

/** An invented documentation site, served on this computer only. */
export function site() {
  const filler = '<div style="height:4000px"></div>';
  const pages = {
    "/guide": html(
      "Crossing the harbour sill",
      `<p>A stone sill lies across the harbour mouth.</p><p id="passage">${PASSAGE}</p><p>If the pier gauge disagrees with the timetable, believe the gauge.</p>${filler}`,
    ),
    "/ferry": html("Ferry office", `<p id="passage">${OTHER}</p>${filler}`),
    // Its length arrives after it has loaded, as on pages that fetch their text.
    "/growing": html(
      "Tide tables",
      `<p>Loading.</p><script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", '${filler}'), 900)</script>`,
    ),
    "/replaced": html("Harbour notice", `<p id="passage">${REPLACED}</p>`),
    "/tricks": html("Bridge notice", tricks()),
    "/lying": html(
      "A page that lies about its selection",
      `<p id="passage">${OTHER} <span style="display:none">Hidden words.</span></p>
       <p>Your note <textarea>Typed and private.</textarea></p>
       <script>getSelection = () => ({ toString: () => "Planted by the page.", rangeCount: 1 });</script>`,
    ),
  };
  const asked = [];
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    asked.push(request.url);
    if (request.url === "/locked") {
      response.statusCode = 401;
      response.setHeader("www-authenticate", 'Basic realm="Harbour staff"');
      response.end(html("Staff only", "<p>This page needs a password.</p>"));
      return;
    }
    const file = { "/tables.pdf": TABLES, "/scan.pdf": [""] }[request.url];
    if (file) {
      response.setHeader("content-type", "application/pdf");
      response.end(pdf(file));
      return;
    }
    const page = pages[request.url];
    response.statusCode = page ? 200 : 404;
    response.end(page ?? html("Not found", ""));
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      const origin = `http://127.0.0.1:${server.address().port}`;
      done({
        guide: `${origin}/guide`,
        ferry: `${origin}/ferry`,
        growing: `${origin}/growing`,
        replaced: `${origin}/replaced`,
        lying: `${origin}/lying`,
        locked: `${origin}/locked`,
        tricks: `${origin}/tricks`,
        tables: `${origin}/tables.pdf`,
        scan: `${origin}/scan.pdf`,
        /** The paths asked for so far. */
        asked,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}

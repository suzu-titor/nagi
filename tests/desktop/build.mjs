// What the tests of Build share: the service with an agent that costs nothing, and its page.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { CHROMIUM, connect } from "./engine.mjs";

/** The process that listens there. */
export const listener = (port) => {
  const ask = `(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Ignore).OwningProcess`;
  const said = spawnSync("powershell", ["-NoProfile", "-Command", ask], { encoding: "utf8" });
  return Number(said.stdout.trim().split(/\s+/)[0]) || null;
};

/** The Build service, made by `vendor/t3code/build.mjs`. */
export const made =
  process.env.NAGI_BUILD_DIR ?? join(import.meta.dirname, "../../src-tauri/t3code");

/** Ends a test file that needs the service where there is none. */
export function needsBuild() {
  if (existsSync(join(made, "node.exe"))) return;
  console.log("Skipped: the Build service has not been made here (vendor/t3code/build.mjs).");
  process.exit(0);
}

/** Build of one suite, with `simulated-acp-agent.mjs` as its only agent. */
export function build(run) {
  const log = join(run.root, "build-agent.jsonl");
  const home = join(run.root, "person");
  let browser;
  const self = {
    /** Starts Nagi with the service. Nothing in it reaches this person's own agents. */
    async start(options = {}) {
      const settings = join(run.data, "build", "userdata", "settings.json");
      if (!existsSync(settings)) {
        mkdirSync(join(run.data, "build", "userdata"), { recursive: true });
        const config = {
          source: "local",
          agentId: "simulated",
          commandPath: process.execPath,
          commandArgs: [join(import.meta.dirname, "simulated-acp-agent.mjs"), log],
        };
        // It stands where Claude does, which the tests ask for by name: no other assistant takes
        // the place of one that is asked for.
        const claudeAgent = {
          driver: "acpRegistry",
          displayName: "Simulated",
          enabled: true,
          config,
        };
        writeFileSync(settings, JSON.stringify({ providerInstances: { claudeAgent } }));
      }
      // WebView2 does not start for a person without these.
      for (const part of ["Local/Temp", "Roaming", "LocalLow"]) {
        mkdirSync(join(home, "AppData", part), { recursive: true });
      }
      mkdirSync(join(home, ".codex"), { recursive: true });
      return run.start({
        ...options,
        env: {
          NAGI_BUILD_DIR: made,
          USERPROFILE: home,
          HOME: home,
          CODEX_HOME: join(home, ".codex"),
          ...options.env,
        },
      });
    },
    /** What the simulated agent recorded, oldest first. */
    agent(event) {
      if (!existsSync(log)) return [];
      const all = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
      return event ? all.filter((one) => one.event === event) : all;
    },
    /** The page of Build, once it is there. */
    async page() {
      // One Chromium has all of Nagi's pages, and says which there are when a connection starts.
      const { port } = JSON.parse(readFileSync(join(run.data, "build/nagi.json"), "utf8"));
      const own = (one) => !CHROMIUM || one.url().startsWith(`http://127.0.0.1:${port}/`);
      const there = () =>
        browser?.isConnected() &&
        browser
          .contexts()
          .flatMap((context) => context.pages())
          .find(own);
      const page = await until(
        // It is empty until the service gives it its address, and loads once more then.
        async () => {
          if (!there() && (CHROMIUM || !browser?.isConnected())) {
            browser = await connect(join(run.data, "build-view"));
            run.app.keep(browser);
          }
          const one = there();
          return (await one?.evaluate(() => !!window.__nagi).catch(() => false)) && one;
        },
        "the page of Build",
        60_000,
      );
      // On a busy PC what the service does takes long, and that is no fault.
      page.setDefaultTimeout(60_000);
      return page;
    },
    /** As `page`, once it is on screen. One that draws nothing says how it stands. */
    async shown() {
      const page = await self.page();
      const drew = () => new Promise((done) => requestAnimationFrame(() => done(true)));
      const soon = new Promise((done) => setTimeout(done, 40_000, false));
      if (await Promise.race([page.evaluate(drew), soon])) return page;
      const state = await page.evaluate(() => [document.visibilityState, innerWidth, innerHeight]);
      const ui = await run.app.ui.evaluate(() => [
        document.visibilityState,
        document.querySelector(".t3-page")?.innerHTML.slice(0, 400),
      ]);
      throw new Error(`Build draws nothing: ${JSON.stringify({ state, ui })}`);
    },
    /** Goes to Build, which stays where it is when a link from it opens next to it. */
    async back() {
      const { ui } = run.app;
      const way = ui
        .getByRole("radiogroup", { name: "Layout" })
        .getByRole("radio", { name: "Build" });
      if (!(await ui.locator(".t3-page").isVisible())) await way.click();
      return self.shown();
    },
    port: () => JSON.parse(readFileSync(join(run.data, "build/nagi.json"), "utf8")).port,
    threads: () => run.app.invoke("t3_threads"),
    /** The conversation with this id, once `ready` says it is as expected. */
    thread: (id, ready = () => true, ms = 60_000) =>
      until(
        async () => (await self.threads()).find((one) => one.id === id && ready(one)),
        "the conversation in Build",
        ms,
      ),
  };
  return self;
}

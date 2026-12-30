// The first-time tester's day, from a new profile to a page that works: the welcome, an article,
// a question, a research with sources, a notebook, a build, its preview, keeping it, changing it,
// undoing that, and everything still there after a restart. The assistants are SIMULATED and the
// web is on this computer, so it shows the way and not how clever the answers are.
//
// It counts what a person has to do. "herbs.json" beside the pictures has every press and wait.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { until } from "./app.mjs";
import { build, needsBuild } from "./build.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

needsBuild();

const PAGES = {
  "/article": [
    "Growing herbs in a kitchen",
    "Basil wants water as soon as the top of the soil is dry, about every two days in summer. ",
  ],
  "/basil": ["Watering basil", "Water basil at the root in the morning and let the pot drain. "],
  "/light": ["Light for herbs", "Thyme and rosemary need six hours of sun and dry soil. "],
};
async function web() {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://127.0.0.1");
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (pathname === "/find") {
      const found = ["/basil", "/light"].map(
        (p) => `<li><h3><a href="${p}">${PAGES[p][0]}</a></h3>`,
      );
      return response.end(`<title>Find</title><ol>${found.join("")}</ol>`);
    }
    const [title, line] = PAGES[pathname] ?? ["Nothing here", ""];
    const text = `<p>${line.repeat(4)}</p>`.repeat(5);
    response.end(`<!doctype html><title>${title}</title><h1>${title}</h1><main>${text}</main>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  // A step that fails must not leave the whole run waiting for this.
  server.unref();
  return { at: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

part("herbs", async ({ run, ui, step }) => {
  const b = build(run);
  const site = await web();
  const page = () => ui.page();
  const did = [];
  let now = "";
  /** One press of the person, and how long it took until they saw what it was for. */
  const press = async (what, where, seen) => {
    const from = Date.now();
    await where.click();
    await seen?.();
    did.push({ part: now, kind: "press", what, ms: Date.now() - from });
  };
  const write = async (what, where, text) => {
    await where.fill(text);
    did.push({ part: now, kind: "write", what, ms: 0 });
  };
  const doing = (name, work) =>
    step(name, async () => {
      now = name;
      await work();
      await run.shot(name);
    });
  const shows = (locator, ms = 60_000) => locator.first().waitFor({ timeout: ms });
  const named = (name, within = page()) =>
    within.getByRole("button", { name, exact: true }).first();
  let folder;
  let thread;
  const boxesIn = (at) => {
    const text = readFileSync(join(at, "herbs.html"), "utf8");
    return text.match(/type="checkbox"/g).length;
  };
  /** The page that was made, in a tab, with this many herbs. */
  const herbs = async (count) => {
    const tab = await until(
      async () => (await run.app.pages()).find((one) => one.url().endsWith("/herbs.html")),
      "a tab with the page",
    );
    await until(async () => (await tab.getByRole("checkbox").count()) === count, `${count} herbs`);
    return tab;
  };
  /** What researches wrote, in whichever place. */
  const notes = async () => {
    const [done] = (await run.app.invoke("handoff_list")).filter((h) => h.kind === "research");
    const all = await run.app.invoke("note_list", {
      ...{ workspaceId: done.workspaceId, notebookId: null },
    });
    return all.filter((note) => note.id === done.detail.noteId);
  };

  await doing("1 the welcome", async () => {
    // Browsers of whoever runs this are none of the test's business.
    const own = join(run.root, "person/AppData");
    const launch = Date.now();
    await b.start({
      welcome: true,
      env: { LOCALAPPDATA: join(own, "Local"), APPDATA: join(own, "Roaming") },
    });
    const settings = await run.app.invoke("settings_load");
    await run.app.invoke("settings_save", {
      settings: { ...settings, searchUrl: `${site.at}/find?q=%s` },
    });
    await page().reload();
    const title = (words) => page().getByRole("heading", { level: 1, name: words });
    await shows(title("Ask, research and build in one place"));
    did.push({ part: now, kind: "wait", what: "Welcome", ms: Date.now() - launch });
    await press("Begin", named("Begin"), () => shows(title("Connect an assistant")));
    const on = page()
      .getByRole("button", { name: /^(Continue|Skip for now)$/ })
      .first();
    await shows(page().locator('.pr-row[data-provider="claude"][data-state="connected"]'));
    await press("Continue", on, () => shows(title("Bring things along")));
    await press("Continue", on, () => shows(title("Your modes")));
    await press("Continue", on, () => shows(title(/^Good/)));
    await run.shot("the last step of the welcome");
    await press("Start browsing", named(/^Start browsing$/), () =>
      shows(page().locator(".sh, .gr:not(.wl)")),
    );
  });

  await doing("2 an article", async () => {
    if (await page().locator(".gr:not(.wl)").count()) {
      await press(
        "Internet",
        page()
          .getByRole("button", { name: /^Internet/ })
          .first(),
        () => shows(page().locator(".sh")),
      );
    }
    await ui.go(`${site.at}/article`);
    did.push({ part: now, kind: "write", what: "the address", ms: 0 });
    await run.app.page((tab) => tab.url().endsWith("/article"), "the article");
  });

  await doing("3 a question about it", async () => {
    await press("Ask", named("Ask Nagi"), () => ui.box().waitFor());
    await write("a question", ui.box(), "How often does basil want water?");
    await press("Send", ui.send(), () => shows(ui.marker(1)));
    assert.match(await ui.messages().innerText(), /Basil wants water/);
  });

  await doing("4 a deeper research", async () => {
    await write("a wish", ui.box(), "research how to keep herbs alive in a kitchen");
    const card = page().getByRole("region", { name: "Research: Keeping kitchen herbs alive" });
    await press("Send", ui.send(), () =>
      shows(card.getByText(/^Written from \d+ sources/), 90_000),
    );
    // The answer is read where it was asked for, and nothing covers the window to say so.
    await shows(card.getByText(/The page says/));
    await new Promise((later) => setTimeout(later, 600));
    assert.equal(
      await page()
        .getByText(/^Finished: /)
        .count(),
      0,
    );
  });

  await doing("5 the sources behind it", async () => {
    await press("Open in Research", named("Open in Research"), () =>
      shows(page().getByRole("article", { name: /What Nagi found out|Keeping kitchen herbs/ })),
    );
    await press(
      "a citation",
      page()
        .getByRole("link", { name: /^Source 1/ })
        .first(),
      () => shows(page().locator("mark, [data-passage-marked], .rd-marked")),
    );
  });

  await doing("6 it is in a notebook", async () => {
    // Nobody has to save it: the research wrote its own page, with its sources.
    const [note] = await notes();
    assert.match(note.body, /The page says/);
    assert.ok(note.sources.length > 0);
  });

  await doing("7 a build from it", async () => {
    await press("Browse", ui.layout("Browse"), () => shows(ui.box()));
    await write("a wish", ui.box(), "build me a herb checklist page, write herbs.html");
    await press("See what goes along", named("See what goes along"), () =>
      shows(page().getByRole("dialog", { name: "Start a build" })),
    );
    const sheet = page().getByRole("dialog", { name: "Start a build" });
    await shows(sheet.getByText("Keeping kitchen herbs alive"));
    await run.shot("7 what goes along");
    const launch = Date.now();
    await press("Start building", named("Start building", sheet), () =>
      shows(page().getByRole("region", { name: /^Build: / })),
    );
    // The card appears while the service is still starting.
    const item = await until(
      async () => (await run.app.invoke("handoff_list")).find((h) => h.detail.serviceId),
      "the conversation in Build",
      90_000,
    );
    did.push({ part: now, kind: "wait", what: "Thread saved", ms: Date.now() - launch });
    thread = item.detail.serviceId;
    folder = (await run.app.invoke("workspace_list")).find((w) => w.id === item.workspaceId).path;
    // It takes the findings with it, and asks before it writes.
    await b.thread(thread, (one) => one.state === "done", 90_000);
    const finished = Date.now();
    assert.equal(existsSync(join(folder, "herbs.html")), true);
    await shows(named("Open page"));
    did.push({ part: now, kind: "wait", what: "Preview ready", ms: Date.now() - finished });
  });

  await doing("8 the page it made", async () => {
    // Straight from the card in the conversation. Nobody has to know Build for it.
    await press("Open page", named("Open page"), () => herbs(3));
  });

  await doing("9 what it changed, and keeping it", async () => {
    await press("Build", ui.layout("Build"), async () =>
      shows((await b.shown()).getByText("1 file changed")),
    );
    const built = await b.shown();
    await press("See changes", named("See changes", built), () =>
      // A line of the file itself: its name is in the conversation as well.
      shows(built.getByText("Basil")),
    );
    await run.shot("9 the changes");
    await press("Keep", named("Keep", built), () =>
      built.getByText("1 file changed").first().waitFor({ state: "detached" }),
    );
  });

  await doing("10 another wish", async () => {
    const built = await b.shown();
    const box = built.getByRole("textbox").or(built.locator("[contenteditable=true]")).last();
    await box.click();
    await built.keyboard.type("add a fourth herb, write herbs.html");
    did.push({ part: now, kind: "write", what: "a wish", ms: 0 });
    await built.keyboard.press("Enter");
    // Beside the panel with the changes the bar has no room for more than its buttons.
    await shows(named("Keep", built));
    // The tab that is open shows it by itself, without being loaded again by hand.
    // While Build is open the switch between the three is drawn by Build's own page.
    await press("Browse", built.getByRole("radio", { name: "Browse" }), () => herbs(4));
    await run.shot("10 the page has it");
    await press("Build", ui.layout("Build"), () => b.shown());
  });

  await doing("11 undoing that, and only that", async () => {
    const built = await b.shown();
    await press("Undo files", named("Undo files", built), () =>
      until(() => boxesIn(folder) === 3, "the file to be as it was"),
    );
    await shows(built.getByText("add a fourth herb, write herbs.html"));
    // The tab that has been open all along shows it too.
    await press("Browse", built.getByRole("radio", { name: "Browse" }), () => herbs(3));
    await run.shot("11 the page has it");
  });

  await doing("12 after a restart", async () => {
    // What a page like this one remembers, such as what is ticked.
    await (await herbs(3)).evaluate(() => localStorage.setItem("ticked", "basil"));
    await run.close();
    await b.start();
    await page().waitForLoadState();
    const all = await b.threads();
    assert.ok(all.some((one) => one.id === thread));
    assert.equal(boxesIn(folder), 3);
    assert.match((await notes())[0].body, /The page says/);
    await press("Resume", page().getByRole("button", { name: /^Resume / }), () =>
      shows(ui.layout("Build")),
    );
    await press("Build", ui.layout("Build"), () => b.shown());
    await run.app.invoke("t3_go", { threadId: thread });
    const built = await b.shown();
    await shows(built.getByText("add a fourth herb, write herbs.html"));
    // The tab with the page is there, though nothing served it since the start.
    let again;
    await press("Browse", built.getByRole("radio", { name: "Browse" }), async () => {
      again = await herbs(3);
    });
    assert.equal(await again.evaluate(() => localStorage.getItem("ticked")), "basil");
    noProblems(run);
  });

  const presses = did.filter((one) => one.kind === "press");
  const longest = presses.reduce((most, one) => (one.ms > most.ms ? one : most));
  console.log(
    `${presses.length} presses, ${did.filter((one) => one.kind === "write").length} things written`,
  );
  console.log(`the longest wait: ${longest.what} (${longest.part}), ${longest.ms} ms`);
  writeFileSync(join(run.output, "herbs.json"), JSON.stringify(did, null, 2));
});

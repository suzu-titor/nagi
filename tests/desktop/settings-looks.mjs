// Every Appearance, AI and notebook setting changes something a person can see or
// something that is sent. Theme files go through Windows' own dialog. SIMULATED agent.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { PASSAGE } from "./suite.mjs";

const style = (element, property) =>
  element.evaluate((node, property) => getComputedStyle(node)[property], property);

part("settings looks and AI", async ({ run, docs, ui, step }) => {
  let project;
  const page = () => ui.page();
  const load = () => run.app.invoke("settings_load");
  const screen = () => ui.settingsScreen();
  /** A variable of the window's colours, as it is now. */
  const colour = (name) =>
    page().evaluate(
      (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
      name,
    );
  const slide = async (name, value) => {
    const shown = await ui.settings("Appearance");
    await shown.getByRole("slider", { name, exact: true }).fill(String(value));
  };
  const look = (name, option) => ui.choose("Appearance", name, option);
  const changes = async (element, property, work) => {
    const before = await style(element(), property);
    await work();
    await until(
      async () => (await style(element(), property)) !== before,
      `${property} to change from ${before}`,
    );
  };
  /** Something from the menu's frosted surface, seen over the window. */
  const blur = async () => {
    await ui.closeSettings();
    await ui.address().focus();
    await page().keyboard.press("Control+k");
    const value = await style(page().locator("dialog .ui-palette-body"), "backdropFilter");
    await page().keyboard.press("Escape");
    return value;
  };
  const latest = () => run.agent("run").at(-1);
  const flag = (name) => latest().args[latest().args.indexOf(name) + 1];
  const conversation = async () => {
    await ui.closeSettings();
    await ui.showConversation();
  };
  const option = async (name, wanted) => {
    const shown = await ui.settings("AI and agents");
    const box = shown.getByRole("combobox", { name, exact: true });
    const found = await until(
      async () => (await box.locator("option").allTextContents()).find((o) => wanted.test(o)),
      `${wanted} among ${name}`,
      30_000,
    );
    await box.selectOption({ label: found });
  };

  await step("fonts, size, shape, colour and movement change the window", async () => {
    await run.start();
    project = await ui.openSample();
    const shown = await ui.settings("Appearance");
    const word = () =>
      screen()
        .getByRole("navigation", { name: "Settings categories" })
        .getByRole("button", { name: "Appearance", exact: true });
    const solid = () => shown.getByRole("switch", { name: "Reduce transparency" });

    await changes(word, "fontFamily", () => look("Interface font", "JetBrains Mono"));
    await changes(word, "fontSize", () => slide("Text size", 1.25));
    const back = () => ui.button("Close settings", screen());
    await changes(back, "height", () => look("Density", "Roomy"));
    await changes(word, "borderRadius", () => slide("Corners", 0));
    await changes(solid, "transitionDuration", () => look("Motion", "Less"));

    // The same answer on every computer, also one that has transparency effects off.
    const emulated = await page().context().newCDPSession(page());
    const allowed = { name: "prefers-reduced-transparency", value: "no-preference" };
    await emulated.send("Emulation.setEmulatedMedia", { features: [allowed] });
    await slide("Glass", 1);
    assert.match(await blur(), /blur/);
    await slide("Glass", 0);
    assert.equal(await blur(), "none");
    await slide("Glass", 0.4);
    await ui.setSwitch("Appearance", "Reduce transparency", true);
    assert.equal(await blur(), "none");

    await ui.settings("Appearance");
    await changes(solid, "backgroundColor", () => ui.pick("Appearance", "Accent colour", "Teal"));
    await ui.button("Reset look", shown).click();
    await until(async () => (await load()).look.uiFont === "inter", "the usual look");
    assert.match(await style(word(), "fontFamily"), /Inter/);
  });

  await step("light, dark, themes and the start screen change what is shown", async () => {
    await ui.pick("Appearance", "Light or dark", "Dark");
    await ui.pick("Appearance", "Dark themes", "Midnight");
    await until(async () => (await colour("--chrome")) === "#0b0f18", "Midnight");
    await ui.pick("Appearance", "Light or dark", "Light");
    await ui.pick("Appearance", "Light themes", "Sakura");
    await until(async () => (await colour("--chrome")) === "#ecdee1", "Sakura");

    const sky = page().locator(".gr[data-sky]");
    for (const [name, count] of [
      ["Plain", 0],
      ["Follows the time", 1],
    ]) {
      await ui.choose("Appearance", "Sky", name);
      await ui.closeSettings();
      await ui.command("close project");
      await page().locator(".gr").waitFor();
      await until(async () => (await sky.count()) === count, `the greeting with ${name}`);
      await ui.openProject(project.name);
    }
  });

  await step("a theme is made, exported, deleted and imported again as a file", async () => {
    const shown = await ui.settings("Appearance");
    await ui.button("Make your own from Sakura", shown).click();
    const editor = shown.getByRole("form", { name: "Edit theme" });
    const chrome = editor.getByRole("textbox", { name: "Window and toolbar", exact: true });
    await chrome.fill("#ffeedd");
    // The whole window wears the theme while it is edited.
    await until(async () => (await colour("--chrome")) === "#ffeedd", "the colour");
    await editor.getByRole("textbox", { name: "Name" }).fill("Tide");
    await ui.button("Save theme", editor).click();
    await ui.button("Edit Tide", shown).click();
    await chrome.fill("#ddeeff");
    await until(async () => (await colour("--chrome")) === "#ddeeff", "the tried colour");
    await ui.button("Cancel", editor).click();
    await until(async () => (await colour("--chrome")) === "#ffeedd", "the saved colour");

    const file = join(run.root, "tide.nagitheme");
    // The one in the list of own themes, not the button for the theme being worn.
    await ui.button("Export Tide", shown.getByRole("listitem")).click();
    await ui.answerDialog(file);
    await shown.getByText("Saved Tide as a theme file.").waitFor();
    if (!existsSync(file)) {
      // Where Windows' dialog put it instead says what went wrong with the answer.
      const places = [
        run.root,
        homedir(),
        join(homedir(), "Documents"),
        join(homedir(), "Desktop"),
      ];
      const found = places
        .filter((folder) => existsSync(folder))
        .flatMap((folder) => readdirSync(folder).map((name) => join(folder, name)))
        .filter((path) => /nagitheme/i.test(path));
      assert.fail(`saved elsewhere: ${found.join(", ") || "not found"}`);
    }
    assert.equal(JSON.parse(readFileSync(file, "utf8")).theme.colors.chrome, "#ffeedd");
    await ui.button("Duplicate Tide", shown).click();
    await ui.button("Delete Tide copy", shown).click();
    await ui.button("Delete Tide", shown).click();
    await until(async () => (await load()).customThemes.length === 0, "no own theme");

    await ui.button("Import a theme", shown).click();
    await ui.answerDialog(file);
    await shown.getByText("Imported Tide.").waitFor();
    await until(async () => (await colour("--chrome")) === "#ffeedd", "the imported theme");
    const wrong = join(run.root, "wrong.nagitheme");
    writeFileSync(wrong, "not a theme");
    await ui.button("Import a theme", shown).click();
    await ui.answerDialog(wrong);
    await shown.getByRole("alert").filter({ hasText: "Couldn't import" }).waitFor();
  });

  await step("who answers, how hard it thinks and what it may do reach the agent", async () => {
    const shown = await ui.settings("AI and agents");
    const probes = run.agent("probe").length;
    await ui.button("Check again", shown).click();
    await until(() => run.agent("probe").length > probes, "another look for assistants");
    await option("Questions go to", /^Claude, Opus/);
    await ui.choose("AI and agents", "Effort", "High");
    await conversation();
    await ui.say("Hello.", "Ask");
    await ui.lastRun(project.id);
    // Browse takes the fast one by itself. The choice counts in the other places.
    assert.deepEqual([flag("--model"), flag("--effort")], ["haiku", "low"]);
    await ui.layout("Build").click();
    await ui.say("Hello again.", "Ask");
    await ui.lastRun(project.id);
    assert.deepEqual([flag("--model"), flag("--effort")], ["opus", "high"]);
    await ui.layout("Browse").click();

    await option("Builds go to", /Haiku/);
    await ui.choose("AI and agents", "Wait for you before", "Commands and changes to files");
    await conversation();
    await ui.newConversation();
    await ui.say("Add a line.", "Build");
    // The command is asked about either way. The change to a file only with this choice.
    await ui.yes().click({ timeout: 30_000 });
    await ui
      .asks()
      .filter({ hasText: /wants to change a file|File change approval/ })
      .waitFor({ timeout: 30_000 });
    assert.deepEqual([flag("--model"), flag("--permission-mode")], ["haiku", "manual"]);
    await ui.no().click();
    await ui.lastRun(project.id);
    await ui.choose("AI and agents", "Wait for you before", "Commands");
  });

  await step("helpers can be turned off, and their number set", async () => {
    const most = page().getByRole("button", { name: /at once$/ });
    await ui.setSwitch("AI and agents", "Let builds hand work to helpers", false);
    await conversation();
    await ui.newConversation();
    await ui.mode("Build");
    assert.equal(await most.count(), 0);
    await ui.say("[simulate: question] Which one?", "Build");
    await ui.lastRun(project.id);
    assert.ok(!latest().args.join(" ").includes("mcp__nagi__delegate"), "helpers were offered");

    await ui.setSwitch("AI and agents", "Let builds hand work to helpers", true);
    await ui.choose("AI and agents", "Helpers at once", "3");
    await conversation();
    await ui.newConversation();
    await ui.mode("Build");
    await ui.button("up to 3 at once").waitFor();
  });

  await step("with one build at once a second waits, with two both run", async () => {
    await ui.choose("AI and agents", "Builds at once", "1");
    const busy = () => run.agent("waiting").length;
    const before = busy();
    const build = async (words) => {
      await conversation();
      await ui.newConversation();
      await ui.say(`[simulate: wait] ${words}`, "Build");
    };
    await build("First.");
    await until(() => busy() === before + 1, "the first build", 30_000);
    await build("Second.");
    await ui.conversation().getByText("Waiting for a free place").waitFor();
    await sleep(1_000);
    assert.equal(busy(), before + 1, "the second started beside the first");

    await ui.choose("AI and agents", "Builds at once", "2");
    await until(() => busy() === before + 2, "the second build", 30_000);
    await conversation();
    await ui.stop().click();
    await ui.lastRun(project.id, "cancelled");
    await ui.layout("Build").click();
    await ui.railShow("All");
    // What works is folded away until it needs somebody.
    await ui
      .rail()
      .getByRole("button", { name: /^Working/ })
      .click();
    await ui.railRow("[simulate: wait] First.").click();
    await ui.stop().click();
    await ui.button("Send", ui.composer()).waitFor();
    await ui.layout("Browse").click();
  });

  await step("which pages go with a question follows the choices", async () => {
    await conversation();
    await ui.newConversation();
    await ui.closeSettings();
    await ui.go(docs.guide);
    const web = await run.app.page((p) => p.url() === docs.guide, "the guide");
    await ui.showConversation();
    await ui.mode("Ask");
    const line = ui.pageLine();
    await line.getByText("Added when you ask about it").waitFor();
    await ui.choose("AI and agents", "Pages you have open", "Add to every question");
    await conversation();
    await line.getByText("Added to every question").waitFor();
    await ui.say("Good morning.");
    assert.ok((await ui.prompt(await ui.lastRun(project.id))).includes(PASSAGE), "not sent");
    await ui.choose("AI and agents", "Pages you have open", "Add when I ask about them");

    await web.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById("passage"));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await conversation();
    await ui.box().fill("Explain this");
    await line.getByText(/selected words$/).waitFor();
    // Asked afresh, the same words now mean the whole page.
    await ui.box().fill("");
    await ui.setSwitch("AI and agents", "Use selected text", false);
    await conversation();
    await ui.box().fill("Explain this");
    await line.getByText(/^Whole page,|^Sent before,/).waitFor();
    assert.equal(await line.getByText(/selected words$/).count(), 0);
    await ui.box().fill("");
    await ui.setSwitch("AI and agents", "Use selected text", true);

    const shown = await ui.settings("AI and agents");
    await shown.getByRole("textbox", { name: "Add a site" }).fill("127.0.0.1");
    await ui.button("Add", shown).click();
    const choice = shown.getByRole("combobox", { name: "Pages on 127.0.0.1" });
    assert.equal(await choice.inputValue(), "Never read them");
    await conversation();
    await ui.newConversation();
    await line.getByText("Nagi does not read this site").waitFor();
    // Turned off wins, also over adding pages to every question.
    await ui.choose("AI and agents", "Pages you have open", "Add to every question");
    await conversation();
    await ui.say("Good evening.");
    const done = await ui.lastRun(project.id);
    assert.ok(!(await ui.prompt(done)).includes(PASSAGE), "a site turned off was read");
    await ui.choose("AI and agents", "Pages you have open", "Add when I ask about them");
    const again = await ui.settings("AI and agents");
    await ui.button("Remove the choice for 127.0.0.1", again).click();
  });

  let title;
  await step("saved answers, the page's look and its citations follow", async () => {
    // Two notebooks, so that the choice is not simply the only one there is.
    const make = (title) =>
      run.app.invoke("notebook_create", {
        ...{ workspaceId: project.id, title, color: "sand", symbol: "wave", texture: "cloth" },
      });
    await make("Notes");
    const book = await make("Tides");
    await ui.closeSettings();
    await page().reload();
    await page().waitForSelector(".gr, .sh");
    await ui.openProject(project.name);
    await ui.choose("Research and notebooks", "Default notebook", "Tides");
    await conversation();
    await ui.newConversation();
    await ui.addPage();
    await ui.say("When may a boat cross?");
    await ui.lastRun(project.id);
    await ui.conversation().getByRole("button", { name: "Save to notebook" }).last().click();
    await ui.confirmSave();
    const note = await until(async () => {
      const where = { workspaceId: project.id, notebookId: book.id };
      return (await run.app.invoke("note_list", where)).find((n) => n.sources.length);
    }, "the answer in the chosen notebook");
    title = note.title;

    await ui.showNotebook();
    await ui.openNote(title, "Tides");
    const cite = () => ui.noteBody().getByRole("button", { name: /^Source 1:/ });
    assert.equal(await cite().first().textContent(), "1");
    await ui.choose("Research and notebooks", "Citations", "Titles");
    await ui.closeSettings();
    await until(async () => (await cite().first().textContent()) !== "1", "a title");

    await look("Reading font", "Georgia");
    await ui.closeSettings();
    await until(
      async () => (await style(ui.noteBody(), "fontFamily")).startsWith("Georgia"),
      "the reading font on the page",
    );
    await ui.choose("Research and notebooks", "Notebook font", "Newsreader");
    await ui.closeSettings();
    await until(
      async () => (await style(ui.noteBody(), "fontFamily")).includes("Newsreader"),
      "Newsreader on the page",
    );
    const width = async (name) => {
      await ui.choose("Research and notebooks", "Line width", name);
      await ui.closeSettings();
      await sleep(300);
      return parseFloat(await style(ui.noteTitle(), "maxWidth"));
    };
    assert.ok((await width("Narrow")) < (await width("Wide")), "the column is no wider");
  });

  await step("the choices are still there after a restart, and old talk settles", async () => {
    await ui.choose("AI and agents", "Settle quiet conversations", "After 3 days");
    const loaded = () => option("Questions go to", /^Claude, Opus/);
    await loaded();
    const choices = await ui.choices();
    const settings = await load();
    await run.close();

    const file = readdirSync(run.data).find((f) => /\.(db|sqlite3?)$/.test(f));
    const db = new DatabaseSync(join(run.data, file));
    const then = Date.now() - 10 * 86_400_000;
    db.prepare("UPDATE threads SET updated_at = ?, seen_at = ?").run(then, then);
    db.prepare("UPDATE agent_runs SET ended_at = ?").run(then);
    db.close();

    await run.start();
    await page().waitForSelector(".gr, .sh");
    await ui.openProject(project.name);
    assert.deepEqual(await load(), settings);
    await loaded();
    assert.deepEqual(await ui.choices(), choices);
    await ui.closeSettings();
    assert.equal(await colour("--chrome"), "#ffeedd");

    await ui.layout("Build").click();
    const settled = ui.rail().getByRole("button", { name: /^Settled/ });
    await settled.click();
    await ui.railRow("Hello.").waitFor();
  });
});

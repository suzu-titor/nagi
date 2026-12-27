// Work that goes on while Browse, Research and Build are in windows of their own: a build that
// asks, what is written but not sent, a page of the notebook, another project, and the way back.
// The assistant is SIMULATED.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";
import { named, windowsOf } from "./windowing.mjs";

const TASK = "Add a line to the harbour page.";

part("windows-modes", async ({ run, docs, ui, step }) => {
  const app = () => run.app;
  const main = () => ui.page();
  const { titles, mode, windows, other, middle, pull, across, goes, inside } = windowsOf(run);
  const free = { x: 700, y: 400 };
  let project;
  const command = async (name) => {
    await main().keyboard.press("Control+K");
    await main()
      .getByRole("combobox", { name: /^Search commands/ })
      .fill(name);
    await main().getByRole("option", { name }).first().click();
  };

  await step("a build that waits for an answer goes along, and is answered there", async () => {
    await run.start();
    project = await ui.openSample();
    await app().invoke("workspace_open_folder", { path: run.folder("Pier gauge") });
    await main().reload();
    await main().waitForSelector(".gr");
    await ui.openProject(project.name);
    await app().place(0, 0);
    await ui.go(docs.guide);
    await goes(main(), "Build");
    await ui.box("Build").fill(TASK);
    await ui.send().click();
    await ui.yes().waitFor({ timeout: 30_000 });
    await pull(main(), mode(main(), "Build"), free, { hold: 500 });
    await windows("Build");
    const page = await other();
    const there = inside(page);
    assert.equal(await mode(main(), "Browse").getAttribute("aria-checked"), "true");
    await there.yes().click({ timeout: 30_000 });
    await there.proposal().waitFor({ timeout: 30_000 });
    await app().screenshot(`${run.output}/build-done.png`, named("Build"));
    await there.button("Discard changes").click();
    await until(() => run.workingCopies().length === 0, "the copy to go");
  });

  await step(
    "what is written there and not sent is in the main window after closing it",
    async () => {
      const there = inside(await other());
      await there.box("Ask").or(there.box("Build")).first().fill("Not sent yet");
      await app().closeWindow(named("Build"));
      await windows();
      assert.equal(await mode(main(), "Browse").getAttribute("aria-checked"), "true");
      await goes(main(), "Build");
      const box = ui.box("Ask").or(ui.box("Build")).first();
      await until(async () => (await box.inputValue()) === "Not sent yet", "the message");
      await box.fill("");
    },
  );

  await step("a build started from a conversation in Browse opens in Build's window", async () => {
    await mode(main(), "Build").click({ button: "right" });
    await ui.menu("Open Build in its own window").click();
    await windows("Build");
    const page = await other();
    await ui.showConversation();
    await ui.box().fill("start a build session based off this website");
    await ui.send().click();
    const card = main().getByRole("region", { name: /^Build: / });
    await ui.button("Open in Build", card).click();
    await inside(page).yes().click({ timeout: 30_000 });
    await inside(page).proposal().waitFor({ timeout: 30_000 });
    assert.equal(await mode(main(), "Browse").getAttribute("aria-checked"), "true");
    await inside(page).button("Discard changes").click();
    await run.shot("the card in Browse");
  });

  await step("another project in one is another project in both", async () => {
    const page = await other();
    const change = async (from, to) => {
      await main()
        .getByRole("button", { name: new RegExp(`^${from}`) })
        .first()
        .click();
      await main()
        .getByRole("menuitem", { name: new RegExp(`^${to}`) })
        .or(main().getByRole("menuitemradio", { name: new RegExp(`^${to}`) }))
        .first()
        .click();
      const there = async () =>
        (await page.locator(".bw-head").textContent()).includes(to) &&
        (await titles(main())).length === (to === project.name ? 1 : 0);
      await until(there, `${to} in both windows`);
    };
    await change(project.name, "Pier gauge");
    await change("Pier gauge", project.name);
  });

  await step(
    "Build goes back when it is dropped on the switch, and Escape changes nothing",
    async () => {
      const page = await other();
      // Small enough for the switch to be on the smallest screen.
      await app().resize(1280, 700);
      await app().place(0, 0);
      await app().place(640, 200, named("Build"));
      const near = () => page.evaluate(() => Math.abs(screenX * devicePixelRatio - 640) < 12);
      await until(near, "the window to know that it has moved");
      const switchAt = await middle(mode(main(), "Research"));
      await pull(page, mode(page, "Build"), await across(page, main(), switchAt), {
        hold: 500,
        before: () => run.shot("over the switch"),
      });
      await windows();
      await until(
        async () => (await mode(main(), "Build").getAttribute("aria-checked")) === "true",
        "Build in the main window",
      );
      await app().resize(1280, 800);
      await app().place(0, 0);
      await pull(main(), mode(main(), "Research"), free, {
        hold: 500,
        before: () => main().keyboard.press("Escape"),
      });
      await sleep(600);
      await windows();
    },
  );

  await step("a terminal goes on in Build's window, and comes back with it", async () => {
    // Those of other conversations are there as well, out of sight.
    const shell = (page) =>
      page.getByRole("region", { name: "Terminal" }).locator("div.build-fill:not([hidden])");
    const written = (page) => shell(page).locator(".xterm-rows").textContent();
    const says = (page, text) =>
      until(async () => (await written(page)).includes(text), `"${text}" in the terminal`, 30_000);
    const type = async (page, line) => {
      await shell(page).locator("textarea").focus();
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
    };
    await goes(main(), "Build");
    await main().getByRole("button", { name: "Terminal", exact: true }).click();
    const ready = async () => (await written(main())).trim() !== "";
    await until(ready, "a prompt", 30_000);
    await type(main(), "$place = 'pier'; 'at the ' + $place");
    await says(main(), "at the pier");
    await pull(main(), mode(main(), "Build"), free, { hold: 500 });
    await windows("Build");
    const page = await other();
    await says(page, "at the pier");
    await type(page, "'still at the ' + $place");
    await says(page, "still at the pier");
    await app().screenshot(`${run.output}/terminal.png`, named("Build"));
    await page.getByRole("button", { name: /^Bring Build back/ }).click();
    await windows();
    await says(main(), "still at the pier");
    await type(main(), "'back from the ' + $place");
    await says(main(), "back from the pier");
    await run.shot("the terminal is back");

    // Every conversation has its own, also one that is only being begun.
    const drawer = main().getByRole("button", { name: "Terminal", exact: true });
    await ui.rail().getByRole("button", { name: "New conversation", exact: true }).click();
    await shell(main()).waitFor({ state: "hidden" });
    await drawer.click();
    await until(ready, "a prompt of its own", 30_000);
    assert.ok(!(await written(main())).includes("pier"));
    await type(main(), "'a new ' + 'berth'");
    await says(main(), "a new berth");
    await ui.box("Build").fill("Paint the berth.");
    await until(async () => (await ui.thread(project.id, "build")) !== null, "a conversation");
    await sleep(500);
    await says(main(), "a new berth");
    await ui.railRow("Crossing the harbour sill").first().click();
    await says(main(), "back from the pier");
    await drawer.click();
  });

  await step("the notebook is written in Research's window and read everywhere", async () => {
    await pull(main(), mode(main(), "Research"), free, { hold: 500 });
    await windows("Research");
    const page = await other();
    await app().screenshot(`${run.output}/research.png`, named("Research"));
    await goes(main(), "Browse");
    await ui.button("Notebook").click();
    await until(() => page.evaluate(() => document.hasFocus()), "Research in front").catch(() =>
      console.log("Research has no focus"),
    );
    await app().screenshot(`${run.output}/research-notebook.png`, named("Research"));
    // Made from the main window, but written there.
    await command("New page");
    const there = inside(page);
    const text = (screen) => screen.noteBody().innerText();
    await there.noteBody().fill("Low water at six.");
    // In a narrow window the way back is in the sidebar that comes out over it.
    await app().resize(1000, 700, named("Research"));
    await page.getByRole("button", { name: "Show sidebar" }).click();
    await page.getByRole("button", { name: /^Bring Research back/ }).click();
    await windows();
    await goes(main(), "Research");
    await ui.button("Notebook").click();
    await until(async () => (await text(ui)) === "Low water at six.", "the page here");
    await ui.noteBody().fill("Low water at seven.");
    await main().getByText("Saved", { exact: true }).waitFor();
  });

  await step(
    "what is written while Research is away is what is there when it is back",
    async () => {
      const text = (screen) => screen.noteBody().innerText();
      await pull(main(), mode(main(), "Research"), free, { hold: 500 });
      await windows("Research");
      const page = await other();
      const there = inside(page);
      // A small screen gives it a narrow window.
      await app().resize(1280, 800, named("Research"));
      await there.button("Notebook").click();
      await until(async () => (await text(there)) === "Low water at seven.", "the page there");
      await there.noteBody().fill("Low water at eight.");
      // The window is closed at once, before the page would have been saved by itself.
      await page.getByRole("button", { name: /^Bring Research back/ }).click();
      await windows();
      await goes(main(), "Research");
      if (!(await ui.noteBody().isVisible())) await ui.button("Notebook").click();
      await until(async () => (await text(ui)) === "Low water at eight.", "the newest text here");
      await run.shot("the page is back");
    },
  );

  await step("Browse goes with its tabs, and comes back with them", async () => {
    await goes(main(), "Browse");
    await ui.newTab(docs.ferry);
    const before = await titles(main());
    await pull(main(), mode(main(), "Browse"), free, { hold: 500 });
    await windows("Browse");
    const page = await other();
    await app().resize(1280, 800, named("Browse"));
    await until(async () => (await titles(page)).length === before.length, "the tabs there");
    assert.deepEqual(await titles(page), before);
    assert.notEqual(await mode(main(), "Browse").getAttribute("aria-checked"), "true");
    const web = await inside(page).newTab(docs.guide);
    await until(() => web.evaluate(() => innerWidth > 300), "its page");
    await app().screenshot(`${run.output}/browse.png`, named("Browse"));
    await run.shot("main without Browse");
    await app().closeWindow(named("Browse"));
    await windows();
    await goes(main(), "Browse");
    await until(async () => (await titles(main())).length === before.length + 1, "all tabs");
    noProblems(run);
  });
});

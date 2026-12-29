// The new tab page as a person arranges it: a clock style, more widgets, moving and
// resizing them with the mouse, the focus timer, and all of it again after a restart.
import assert from "node:assert/strict";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("new tab page", async ({ run, ui, step }) => {
  const page = () => ui.page();
  const widget = (name) => page().getByRole("region", { name, exact: true });
  const tray = () => page().getByRole("complementary", { name: "Customize new tab" });
  const saved = async () => (await run.app.invoke("settings_load")).newTab.current.widgets;
  const place = async (kind) => {
    const { x, y, w, h } = (await saved()).find((one) => one.kind === kind);
    return { x, y, w, h };
  };
  /** Presses at the middle of `from`, moves by a distance in pixels and lets go. */
  const drag = async (from, dx, dy) => {
    await from.scrollIntoViewIfNeeded();
    const box = await from.boundingBox();
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const mouse = page().mouse;
    await mouse.move(at.x, at.y);
    await mouse.down();
    await mouse.move(at.x + dx / 2, at.y + dy / 2, { steps: 4 });
    await mouse.move(at.x + dx, at.y + dy, { steps: 4 });
    await mouse.up();
  };
  const seconds = async () => {
    const [minutes, rest] = (await page().getByRole("timer").innerText()).split(":");
    return Number(minutes) * 60 + Number(rest);
  };
  let arranged;
  let project;

  await step("the page has one search field, and typing goes to it", async () => {
    await run.start();
    await run.app.invoke("workspace_open_folder", { path: run.folder("Pier gauge") });
    project = await ui.openSample();
    await page().getByRole("button", { name: "Customize new tab" }).waitFor();
    await page().keyboard.press("Control+l");
    const focused = () => page().evaluate(() => !!document.activeElement?.closest(".nt-grid"));
    await until(focused, "the page's own field to take the typing");
    await run.shot("first");
  });

  await step("widgets are added and the clock changes style and font", async () => {
    await page().getByRole("button", { name: "Customize new tab" }).click();
    for (const name of ["Focus timer", "Recent projects", "Coding agents"]) {
      await tray()
        .getByRole("button", { name: `Add ${name}` })
        .click();
      await widget(name).waitFor();
    }
    await tray().getByRole("button", { name: "Clock options" }).click();
    await tray().getByRole("radio", { name: "Stacked" }).click();
    await tray().getByLabel("Font").selectOption({ index: 2 });
    await until(async () => {
      const { options } = (await saved()).find((one) => one.kind === "clock");
      return options.preset === "stacked" && options.font !== "preset";
    }, "the clock's style and font to be saved");
    await run.shot("customizing");
  });

  await step("a widget moves and grows with the mouse", async () => {
    const before = await place("timer");
    const handle = widget("Focus timer").locator(".nt-grab");
    const { width } = await handle.boundingBox();
    const square = width / before.w;
    await drag(handle, square * (before.x > 3 ? -2 : 2), 0);
    const moved = await until(async () => {
      const now = await place("timer");
      return now.x !== before.x && now;
    }, "the widget to move");
    assert.deepEqual([moved.w, moved.h], [before.w, before.h]);
    await drag(widget("Focus timer").locator(".nt-resize"), 0, 90);
    await until(async () => (await place("timer")).h === before.h + 1, "the widget to grow");
    await tray().getByRole("button", { name: "Done" }).click();
    arranged = await saved();
  });

  await step("the timer counts, carries on in another tab, and pauses", async () => {
    const timer = widget("Focus timer");
    const all = await seconds();
    await ui.button("Start", timer).click();
    await until(async () => (await seconds()) < all, "the timer to count");
    await page().keyboard.press("Control+t");
    await sleep(1_500);
    const later = await seconds();
    assert.ok(later <= all - 2, `${later} of ${all} seconds left`);
    await ui.button("Pause", timer).click();
    const paused = await seconds();
    await sleep(1_300);
    assert.equal(await seconds(), paused);
    await ui.button("Start", timer).click();
  });

  await step("the other project is listed", async () => {
    await widget("Recent projects").getByText("Pier gauge").waitFor();
    await run.shot("arranged");
  });

  await step("a restart brings back the same page and a timer still running", async () => {
    const left = await seconds();
    assert.equal(await run.close(), 0);
    await run.start();
    await page()
      .getByRole("button", { name: /^Resume/ })
      .click();
    await widget("Focus timer").waitFor();
    assert.deepEqual(await saved(), arranged);
    await until(async () => (await seconds()) < left, "the timer to have carried on");
    await ui.button("Pause", widget("Focus timer")).waitFor();
    await run.shot("after a restart");
    noProblems(run);
  });

  await step("connecting a calendar goes on while Google's page is still coming", async () => {
    await page().getByRole("button", { name: "Customize new tab" }).click();
    if (!(await widget("Calendar").count()))
      await tray().getByRole("button", { name: "Add Calendar" }).click();
    await tray().getByRole("button", { name: "Done" }).click();
    await ui.button("Connect Google Calendar", widget("Calendar")).click();
    // The page can't be reached here. Its tab is there, and nothing says that it is gone.
    const tabs = () => run.app.invoke("tab_list", { workspaceId: project.id });
    await until(
      async () => (await tabs()).some((t) => t.url.startsWith("https://calendar.google.com/")),
      "a tab with Google Calendar",
    );
    for (let n = 0; n < 25; n += 1) {
      assert.equal(await page().getByText("This tab is no longer available.").count(), 0);
      await sleep(100);
    }
    await run.shot("connecting a calendar");
  });
});

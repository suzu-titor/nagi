// biome-ignore-all lint/performance/useDomNodeTextContent: hidden text must not count as a name
// The keyboard alone, and names a screen reader can say. SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

/** Visible controls a screen reader would announce without a name. */
const unnamed = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a[href], input, textarea, select, [role=radio]")]
      .filter((el) => el.checkVisibility() && !el.closest("[aria-hidden=true], [inert], .xterm"))
      .filter((el) => {
        const by = el.getAttribute("aria-labelledby");
        const name =
          el.getAttribute("aria-label") ||
          (by && document.getElementById(by)?.innerText) ||
          el.innerText ||
          [...(el.labels ?? [])].map((l) => l.innerText).join("") ||
          el.getAttribute("title") ||
          el.getAttribute("placeholder");
        return !name?.trim();
      })
      .map((el) => el.outerHTML.slice(0, 160)),
  );

part("keyboard and names", async ({ run, docs, ui, step }) => {
  let project;
  const press = (key) => ui.page().keyboard.press(key);
  /** Presses Tab until `target` has the keyboard. */
  const tabTo = async (target) => {
    const seen = [];
    for (let i = 0; i < 120; i += 1) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      if (i >= 115) {
        seen.push(await ui.page().evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
      }
      await press("Tab");
    }
    assert.fail(`Tab never reaches ${target} (last: ${seen.join(" -> ")})`);
  };

  await step("a question is written and sent without the mouse", async () => {
    await run.start();
    project = await ui.openSample();
    await ui.go(docs.guide);
    await ui.command("ask about this page");
    await ui.box().waitFor();
    await tabTo(ui.box());
    await ui.page().keyboard.type("What are the times?");
    // Who will answer is still being looked up right after the start.
    await until(() => ui.send().isEnabled(), "Send");
    await press("Enter");
    await ui.lastRun(project.id);
  });

  await step("a citation opens and closes from the keyboard", async () => {
    const shown = () => ui.marker(1).getAttribute("aria-expanded");
    await ui.marker(1).focus();
    await press("Enter");
    await until(async () => (await shown()) === "true", "the passage to be shown");
    await ui.marker(1).focus();
    await press("Escape");
    await until(async () => (await shown()) === "false", "the passage to be put away");
  });

  await step("a permission is answered and changes discarded by keyboard", async () => {
    await tabTo(ui.modeChoice("Ask"));
    await press("ArrowRight");
    await tabTo(ui.box("Build"));
    await ui.page().keyboard.type("Add a line.");
    await press("Enter");
    await ui.asks().first().waitFor({ timeout: 30_000 });
    await tabTo(ui.button("Allow once"));
    await press("Enter");
    await ui.lastRun(project.id);
    await tabTo(ui.button("Discard changes"));
    await press("Enter");
  });

  await step("the arrow keys go into a table in the notebook and out of it", async () => {
    await ui.button("Save to notebook", ui.messages()).first().click();
    await ui.confirmSave();
    const [{ title }] = await run.app.invoke("note_list", {
      workspaceId: project.id,
      notebookId: null,
    });
    await ui.showNotebook();
    if (!(await ui.noteBody().isVisible())) await ui.openNote(title);
    const table = ui.noteBody().getByRole("table");
    await ui.noteBody().focus();
    await press("Control+End");
    for (const line of [
      "",
      "",
      "| Height | Window |",
      "|---|---|",
      "| 4.6 m | 90 min |",
      "",
      "Then",
    ]) {
      if (line) await ui.page().keyboard.type(line);
      await press("Enter");
    }
    await table.waitFor();
    for (let i = 0; i < 3; i += 1) await press("ArrowUp");
    await table.waitFor({ state: "detached" });
    await press("End");
    await press("ArrowLeft");
    await ui.page().keyboard.type("or so ");
    for (let i = 0; i < 2; i += 1) await press("ArrowDown");
    await table.getByRole("cell", { name: "90 min or so" }).waitFor();
    await run.shot("table");
  });

  for (const [width, label] of [
    [1280, "wide"],
    [1024, "narrow"],
  ]) {
    await step(`every control has a name when ${label}`, async () => {
      await ui.page().setViewportSize({ width, height: 720 });
      await ui.showConversation();
      assert.deepEqual(await unnamed(ui.page()), []);
    });
  }
});

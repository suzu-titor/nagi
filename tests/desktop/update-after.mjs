// After an update: everything that was there before it still is. The updated Nagi has already
// opened the same data once by itself.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { kept } from "./update-kept.mjs";

part("update-after", async ({ run, ui, step }) => {
  const before = JSON.parse(readFileSync(process.env.NAGI_UPDATE_KEPT, "utf8"));

  await step("nothing is lost, and there is no welcome for those who are in", async () => {
    await run.start({ welcome: true });
    assert.equal(await run.app.invoke("storage_recovery"), null);
    assert.equal(await run.app.ui.locator(".wl").count(), 0);
    await run.shot("first sight");
    assert.deepEqual(await kept(run.app), before);
  });

  await step("the project opens with its tabs, its conversation and its note", async () => {
    const news = run.app.ui.getByRole("dialog", { name: /^What's new/ });
    if (await news.count()) await news.getByRole("button", { name: "Done" }).click();
    const [project] = before.projects;
    await ui.openProject(project.name);
    // The site they came from is gone by now, so they are told by how many there are.
    const rows = run.app.ui.locator("[data-tab]");
    await until(async () => (await rows.count()) === project.tabs.length, "its tabs");
    await run.shot("its tabs");
    await ui.showConversation();
    await ui.messages().getByRole("article").first().waitFor();
    await run.shot("its conversation");
    await ui.layout("Research").click();
    await run.app.ui.getByText(project.notes[0].title).filter({ visible: true }).first().waitFor();
    await run.shot("its notebook");
  });
});

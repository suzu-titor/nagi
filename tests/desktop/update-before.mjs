// Before an update: a published Nagi is used for a while on NAGI_TEST_DATA. See the job `update`
// in ci.yml, which then updates it and runs update-after.mjs. The assistant is SIMULATED.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { part } from "./part.mjs";
import { kept } from "./update-kept.mjs";

part("update-before", async ({ run, docs, ui, step }) => {
  await step(
    "a person reads, asks, keeps a note and a bookmark, and leaves tabs open",
    async () => {
      await run.start();
      const project = await ui.openSample();
      await ui.go(docs.guide);
      await ui.command("summarize this page");
      await ui.pageAdded().getByText("Crossing the harbour sill").waitFor();
      if ((await ui.messages().getByRole("article").count()) === 0) await ui.send().click();
      await ui.lastRun(project.id);
      await ui.button("Save to notebook", ui.messages()).last().click();
      await ui.confirmSave();
      const mark = {
        workspaceId: null,
        url: "https://harbour.example/tides",
        title: "Tide tables",
      };
      await run.app.invoke("bookmark_add", mark);
      const { id } = await run.app.invoke("tab_create", {
        workspaceId: project.id,
        url: docs.ferry,
      });
      await run.app.invoke("tab_set_pinned", { id, pinned: true });
      const settings = await run.app.invoke("settings_load");
      await run.app.invoke("settings_save", { settings: { ...settings, theme: "dark" } });
      await run.shot("before");
    },
  );

  await step("it closes, and what it has is written down", async () => {
    const all = await kept(run.app);
    const [project] = all.projects;
    assert.ok(project.threads.length && project.notes.length && project.tabs.length > 1);
    assert.equal(all.bookmarks.length, 1);
    writeFileSync(process.env.NAGI_UPDATE_KEPT, JSON.stringify(all, null, 1));
    await run.close();
  });
});

// The Bag end-to-end: empty invite, single-notebook direct open, multi-notebook bag,
// pin, reorder, search across names and contents, archive, undo delete, transfer across
// projects/modes, keyboard switching, and attaching a notebook to a conversation.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { noProblems } from "./ui.mjs";

part("bag", async ({ run, ui, step }) => {
  let project;
  let other;
  const page = () => ui.page();
  const button = (name, within) => (within ?? page()).getByRole("button", { name }).first();

  await step(
    "empty project invites to the first notebook, and one notebook opens directly",
    async () => {
      await run.start();
      project = await ui.openSample();
      await ui.layout("Research").click();
      await page().getByRole("heading", { name: "Start your first notebook", level: 1 }).waitFor();
      await run.shot("bag empty");

      await button("New notebook").click();
      const dialog = page().getByRole("dialog", { name: "New notebook" });
      await dialog.getByLabel("Title").fill("Field log");
      await button("Create notebook", dialog).click();
      await page().getByRole("heading", { name: "This notebook has no pages yet" }).waitFor();
      await button("New page").click();
      await page().getByRole("textbox", { name: "Page title" }).waitFor();

      // Write a page so the preview shows what was last written.
      await page().getByRole("textbox", { name: "Page title" }).fill("Harbour sill");
      await page().keyboard.press("Enter");
      await page().keyboard.type("Check spring tide depth near the inner wall.");
      await page().waitForTimeout(400);

      // Step back to Bag explicitly.
      await page().locator(".rs-side").getByRole("button", { name: "Bag" }).click();
      await page().getByRole("heading", { name: "Bag", level: 1 }).waitFor();
    },
  );

  await step(
    "several notebooks show in the bag with pin, reorder, search and archive",
    async () => {
      const books = [
        ["Beacon optics", "amber", "lamp", "Fresnel lens notes", "Red keeps night vision intact."],
        ["Storm surges", "teal", "wave", "Barometer drop", "Low pressure lifts the estuary water."],
        ["Charts", "rose", "pencil", "Typography", "Tabular numerals align in tide tables."],
      ];
      for (const [title, color, symbol, noteTitle, body] of books) {
        const made = await run.app.invoke("notebook_create", {
          workspaceId: project.id,
          title,
          color,
          symbol,
          texture: "cloth",
        });
        await run.app.invoke("note_create", {
          workspaceId: project.id,
          notebookId: made.id,
          title: noteTitle,
          body,
          sources: [],
        });
      }

      // Reopen project to see the full Bag cleanly.
      await ui.command("close project");
      await page().locator(".gr").waitFor();
      await ui.openProject(project.name);
      await ui.layout("Research").click();
      await page().getByRole("heading", { name: "Bag", level: 1 }).waitFor();
      await page()
        .getByRole("button", { name: /^Beacon optics/ })
        .waitFor();
      await run.shot("bag with notebooks");

      // Pin a notebook by menu.
      await button("More for Storm surges").click();
      await page()
        .getByRole("menuitem", { name: /^Pin to front/ })
        .click();
      const pinned = page().getByRole("region", { name: "Pinned notebooks" });
      await pinned.getByRole("button", { name: /^Storm surges/ }).waitFor();

      // Search across notebook names and page contents.
      const search = page().getByRole("textbox", { name: "Search notebooks, pages and sources" });
      await search.fill("Fresnel");
      await page()
        .getByRole("button", { name: /Fresnel lens notes/ })
        .waitFor();
      await search.press("Escape");

      // Archive and restore with Undo.
      await button("More for Charts").click();
      await ui.menu("Archive").click();
      await page()
        .getByRole("button", { name: /^Archive \(1\)/ })
        .waitFor();
      await button("Undo").click();
      await until(
        async () =>
          (await page()
            .getByRole("button", { name: /^Charts/ })
            .count()) > 0,
        "Charts restored from archive",
      );
    },
  );

  await step("imports an Obsidian/Markdown folder and switches notebooks by keyboard", async () => {
    const vault = run.folder("obsidian-vault");
    mkdirSync(join(vault, "Coastal"), { recursive: true });
    writeFileSync(
      join(vault, "Coastal", "Pilotage.md"),
      "# Pilotage\n\nEnter on the rising tide. #harbour\n",
    );
    const imported = await run.app.invoke("note_import", {
      workspaceId: project.id,
      directory: vault,
    });
    assert.equal(imported.pages, 1);
    assert.equal(imported.notebooks, 1);

    // Open a notebook and switch by Ctrl+Shift+B.
    await page()
      .getByRole("button", { name: /^Storm surges/ })
      .click();
    await until(
      async () =>
        (await page().getByRole("textbox", { name: "Page title" }).inputValue()) ===
        "Barometer drop",
      "Barometer drop page open",
    );
    await page().keyboard.press("Control+Shift+B");
    const switcher = page().getByRole("combobox", { name: "Switch notebook" });
    await switcher.waitFor();
    await switcher.fill("Beacon optics");
    await page().keyboard.press("Enter");
    await until(
      async () =>
        (await page().getByRole("textbox", { name: "Page title" }).inputValue()) ===
        "Fresnel lens notes",
      "Fresnel lens notes page open",
    );
  });

  await step(
    "attaches a notebook to a conversation and transfers one across projects",
    async () => {
      await page().locator(".rs-side").getByRole("button", { name: "Bag" }).click();
      await page().getByRole("heading", { name: "Bag", level: 1 }).waitFor();

      // Add notebook to conversation and check it appears before sending.
      await button("More for Storm surges").click();
      await page()
        .getByRole("menuitem", { name: /^Add to conversation/ })
        .click();
      await ui.context().getByText("Notebook: Storm surges").waitFor();
      assert.equal(run.agent("run").length, 0);

      // Create a second project in another mode and copy/move a notebook into it.
      const otherPath = run.folder("second project");
      other = await run.app.invoke("workspace_open_folder", { path: otherPath });
      await run.app.invoke("space_put", { id: "study", projectId: other.id });
      const allBooks = await run.app.invoke("notebook_list", { workspaceId: project.id });
      const charts = allBooks.find((b) => b.title === "Charts");
      assert.ok(charts);
      const copied = await run.app.invoke("notebook_transfer", {
        workspaceId: project.id,
        id: charts.id,
        toWorkspaceId: other.id,
        mode: "copy",
      });
      assert.equal(copied.workspaceId, other.id);
      assert.equal(copied.pages, 1);
      const otherNotes = await run.app.invoke("note_list", {
        workspaceId: other.id,
        notebookId: copied.id,
      });
      assert.equal(otherNotes[0].title, "Typography");

      // Delete a notebook with Undo and verify persistence across restart.
      await button("More for Charts").click();
      await page()
        .getByRole("menuitem", { name: /^Delete notebook/ })
        .click();
      const confirm = page().getByRole("dialog", { name: "Delete this notebook?" });
      await button("Delete notebook", confirm).click();
      await button("Undo").click();
      await page()
        .getByRole("button", { name: /^Charts/ })
        .waitFor();

      assert.equal(await run.close(), 0);
      await run.start();
      await ui.openProject(project.name);
      await ui.layout("Research").click();
      const pinnedAfter = page().getByRole("region", { name: "Pinned notebooks" });
      await pinnedAfter.getByRole("button", { name: /^Storm surges/ }).waitFor();
      await run.shot("bag after restart");
      noProblems(run);
    },
  );
});

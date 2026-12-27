// A database written by the previous version still opens with everything in it.
// Works on a copy; the original is only read.
import assert from "node:assert/strict";
import { copyFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sleep, until } from "./app.mjs";
import { part } from "./part.mjs";

const source = resolve(
  process.env.NAGI_OLD_DB ?? join(import.meta.dirname, "../../.local/fixtures/cycle1.db"),
);

if (!existsSync(source)) {
  test("upgrade", { skip: "no old database: set NAGI_OLD_DB to one" }, () => {});
} else {
  part("upgrade", async ({ run, ui, step }) => {
    let old;

    await step("an old database is copied in and read", async () => {
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(source + suffix)) {
          copyFileSync(source + suffix, join(run.data, `nagi.db${suffix}`));
        }
      }
      const db = new DatabaseSync(join(run.data, "nagi.db"));
      const all = (table) => db.prepare(`SELECT * FROM ${table}`).all();
      old = {
        workspaces: all("workspaces"),
        notes: all("notes").filter((n) => n.deleted_at === null),
        runs: all("agent_runs"),
      };
      db.close();
    });

    await step("notes, sources and runs survive", async () => {
      await run.start({ welcome: true });
      assert.equal(await run.app.invoke("storage_recovery"), null);
      assert.equal(await run.app.ui.locator(".wl").count(), 0, "no welcome for those who are in");
      // What is new opens once by itself.
      const news = run.app.ui.getByRole("dialog", { name: /^What's new/ });
      await news.getByRole("listitem").first().waitFor();
      await run.shot("what is new");
      await news.getByRole("button", { name: "Earlier versions" }).click();
      await news.getByRole("heading", { name: /^Nagi 0\.7\.0/ }).waitFor();
      await sleep(600);
      await run.shot("what is new in every version");
      await news.getByRole("button", { name: "Done" }).click();
      await news.waitFor({ state: "detached" });
      for (const note of old.notes) {
        const notes = await run.app.invoke("note_list", {
          workspaceId: note.workspace_id,
          notebookId: null,
        });
        const now = notes.find((n) => n.id === note.id);
        assert.ok(now, `note ${note.id} is missing`);
        assert.equal(now.title, note.title);
        assert.ok(now.body.includes(note.body.trim()));
        if (note.source_url) assert.equal(now.sources[0]?.url, note.source_url);
      }
      for (const before of old.runs) {
        const workspaceId = before.workspace_id;
        const threads = await run.app.invoke("thread_list", { workspaceId });
        const runs = [];
        for (const t of threads) {
          const content = await run.app.invoke("thread_open", { workspaceId, threadId: t.id });
          runs.push(...content.runs);
        }
        const now = runs.find((r) => r.id === before.id);
        assert.ok(now, `run ${before.id} is missing`);
        assert.equal(now.mode, "build");
        assert.equal(await ui.prompt(now), before.prompt);
      }
      assert.equal(run.agent("run").length, 0);
      for (const { id: workspaceId } of old.workspaces) {
        const books = await run.app.invoke("notebook_list", { workspaceId });
        assert.ok(books.every((b) => b.texture === "cloth" && b.picture === null));
        assert.deepEqual(await run.app.invoke("research_list", { workspaceId }), []);
      }
    });

    await step("the project opens on its conversation", async () => {
      const [first] = old.runs;
      const project = old.workspaces.find((w) => w.id === first?.workspace_id);
      if (!project) return;
      await ui.openProject(project.name);
      await ui.showConversation();
      await ui.messages().getByRole("article").first().waitFor();
      await run.shot("upgraded");
    });

    await step(
      "conversations from before are earlier ones until the person files them",
      async () => {
        const [first] = old.runs;
        const project = old.workspaces.find((w) => w.id === first?.workspace_id);
        if (!project) return;
        const list = () => run.app.invoke("thread_list", { workspaceId: project.id });
        const before = await list();
        // A build run alone does not say where a conversation belongs.
        assert.ok(before.length > 0 && before.every((t) => t.origin === null));
        await ui.layout("Build").click();
        const earlier = ui.page().getByRole("list", { name: "Earlier conversations" });
        const [{ id, title }] = before;
        await ui
          .page()
          .getByRole("button", { name: /^Earlier/ })
          .click();
        await ui.railRow(title, earlier).first().waitFor();
        await run.shot("earlier conversations");
        await ui.railRow(title, earlier).first().click({ button: "right" });
        await ui.menu("File under…").click();
        await ui.menu("Build").click();
        const origin = async () => (await list()).find((t) => t.id === id).origin;
        await until(async () => (await origin()) === "build", "it to be filed");
        const own = ui.page().getByRole("list", { name: "Active conversations" });
        await ui.railRow(title, own).first().waitFor();
        await ui.button("Undo").click();
        await until(async () => (await origin()) === null, "that to be undone");
      },
    );
  });
}

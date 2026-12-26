// Follow the actual restart into each user's separate WebView2 debugging port.
import assert from "node:assert/strict";
import { join } from "node:path";
import { connect, until } from "./app.mjs";
import { part } from "./part.mjs";

part("users", async ({ run, docs }) => {
  const first = await run.start({ agent: false });
  let ui = first.ui;
  const invoke = (cmd, args) =>
    ui.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);
  const change = (action) => invoke("user_change", { action });
  const project = (name) => invoke("workspace_open_folder", { path: run.folder(name) });
  const cookie = async (folder, workspaceId, value) => {
    const url = docs.guide;
    const { id } = await invoke("tab_create", { workspaceId, url });
    await invoke("browser_show", { id, bounds: { x: 10, y: 80, width: 400, height: 300 } });
    const pages = await connect(join(folder, "pages"));
    try {
      const tab = await until(
        () =>
          pages
            .contexts()
            .flatMap((c) => c.pages())
            .find((p) => p.url().startsWith(url)),
        "local website",
      );
      const before = await tab.evaluate(() => document.cookie);
      if (value)
        await tab.evaluate((v) => {
          // biome-ignore lint/suspicious/noDocumentCookie: exercise real site storage
          document.cookie = `owner=${v}; max-age=3600`;
        }, value);
      await invoke("browser_hide_all");
      return before;
    } finally {
      await pages.close();
    }
  };
  const switchUser = async (id, folder) => {
    const closed = ui.waitForEvent("close", { timeout: 30000 });
    await change({ kind: "switch", id, stop: false }).catch(() => {});
    await closed;
    const browser = await connect(join(folder, "ui"));
    ui = await until(() => browser.contexts()[0]?.pages()[0], "restarted interface");
    await ui.waitForSelector(".gr", { timeout: 45000 });
  };
  try {
    const a = await project("Orchard");
    assert.equal(await cookie(run.data, a.id, "first"), "");
    const result = await change({ kind: "save", name: "Avery", symbol: "◇", id: null });
    const id = result.users[1].id;
    const other = join(run.data, "users", id);
    await switchUser(id, other);
    assert.deepEqual(await invoke("workspace_list"), []);
    const b = await project("Meadow");
    assert.equal(await cookie(other, b.id, "other"), "");
    await change({ kind: "ask", on: true });
    await switchUser("first", run.data);
    assert.deepEqual(
      (await invoke("workspace_list")).map((w) => w.id),
      [a.id],
    );
    assert.match(await cookie(run.data, a.id), /owner=first/);
  } finally {
    if (!ui.isClosed()) {
      const closed = ui.waitForEvent("close");
      await invoke("app_quit").catch(() => {});
      await closed;
    }
  }
  const again = await run.start({ agent: false });
  await again.ui.getByRole("heading", { name: "Who is here?" }).waitFor();
  await again.ui.keyboard.press("Enter");
  await again.ui.getByText("Orchard", { exact: true }).first().waitFor();
  await run.close();
});

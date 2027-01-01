// Runs after rolling back from Chromium Nagi to the last WebView2 release (v0.10.6).
// Verifies zero data loss: original Nagi data, data added while on Chromium, and the untouched
// original WebView2 cookies and localStorage all work immediately.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

const PORT = 41937;
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function startCheckServer() {
  const seenHeaders = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, ORIGIN);
    if (url.pathname === "/check") {
      seenHeaders.push(req.headers.cookie ?? "");
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><title>checking</title><script>
        window.__RB = { cookie: document.cookie, ls: localStorage.getItem("nagi_mig_ls") };
        document.title = "rb-done";
      </script>`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  return { server, seenHeaders };
}

part("rollback-after", async ({ run, ui, step }) => {
  const { server, seenHeaders } = await startCheckServer();
  try {
    await step(
      "WebView2 opens cleanly with all data (including additions on Chromium) and original web state",
      async () => {
        await run.start({ agent: false });
        assert.equal(
          await run.app.invoke("storage_recovery"),
          null,
          "nagi.db opened without recovery",
        );

        const bookmarks = await run.app.invoke("bookmark_list", { workspaceId: null });
        assert.ok(
          bookmarks.some((b) => b.url === "https://harbour.example/tides"),
          "original bookmark present after rollback",
        );
        assert.ok(
          bookmarks.some((b) => b.url === "https://harbour.example/after-chromium"),
          "bookmark added on Chromium survived rollback to WebView2",
        );

        const [project] = await run.app.invoke("workspace_list");
        await ui.openProject(project.name);
        const page = await ui.newTab(`${ORIGIN}/check`);
        await until(
          async () => (await page.title()) === "rb-done",
          "rollback page checked",
          20_000,
        );
        const got = await page.evaluate(() => window.__RB);
        assert.ok(
          seenHeaders.some((h) => h.includes("nagi_mig=harbour-cookie")),
          "original WebView2 cookie intact",
        );
        assert.equal(got.ls, "harbour-ls", "original WebView2 localStorage intact");
        await run.close();
      },
    );
  } finally {
    server.close();
  }
});

// Users with data of their own. Changing over starts Nagi again as another process, so this
// follows it through the debugging port of the folder it opens.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { powershell, until } from "./app.mjs";
import { connect, interfacesIn, pagesIn } from "./engine.mjs";
import { part } from "./part.mjs";

part("users", async ({ run, docs, step, ui }) => {
  let page;
  let browser;
  let shots = 0;
  const invoke = (command, args) =>
    page.evaluate(
      ([c, a]) =>
        window.__TAURI_INTERNALS__.invoke(c, a).catch((e) => {
          throw new Error(`${c}: ${JSON.stringify(e)}`);
        }),
      [command, args],
    );
  const change = (action) => invoke("user_change", { action });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = (name) =>
    page.screenshot({ path: join(run.output, `${++shots}-${name}.png`) }).catch(() => {});
  const project = (name) => invoke("workspace_open_folder", { path: run.folder(name) });
  const projects = async () => (await invoke("workspace_list")).map((w) => w.name);
  const folder = (id) => (id === "first" ? run.data : join(run.data, "users", id));
  const env = { NAGI_READY_FILE: join(run.root, "ready") };
  const saved = () => JSON.parse(readFileSync(join(run.data, "users.json"), "utf8"));

  /** Waits for the Nagi that follows this one, and turns to it. */
  const follow = async (id, act, first = ".gr") => {
    const gone = page.waitForEvent("close", { timeout: 30_000 });
    rmSync(env.NAGI_READY_FILE, { force: true });
    const asked = Date.now();
    await act();
    await gone;
    await Promise.all([run.app.letGo(), browser?.close()]);
    // Only then is it sure which browser draws it: the same user can get the same one again.
    await until(() => existsSync(env.NAGI_READY_FILE), "Nagi to say it is ready", 60_000);
    console.log(`Nagi was back after ${Date.now() - asked} ms`);
    await until(
      async () => {
        await browser?.close();
        browser = await connect(join(folder(id), "ui"));
        page = interfacesIn(browser)[0];
        return page?.locator(first).first().isVisible();
      },
      "the next Nagi",
      60_000,
    );
    page.setDefaultTimeout(30_000);
    assert.equal((await change({ kind: "list" })).current, id);
  };
  const quit = async () => {
    const gone = page.waitForEvent("close", { timeout: 30_000 });
    await invoke("app_quit").catch(() => {});
    await gone;
    run.app.child.kill();
  };
  /** Opens a local page and says which cookie it has, before it gets this one. */
  const cookie = async (id, workspaceId, value) => {
    // Pages only show in the project that is open.
    await invoke("workspace_touch", { id: workspaceId });
    const tab = await invoke("tab_create", { workspaceId, url: docs.guide });
    await invoke("browser_show", { id: tab.id, bounds: { x: 10, y: 80, width: 400, height: 300 } });
<<<<<<< HEAD
    const pages = await connect(join(folder(id), "pages"));
    try {
      const site = await until(
        () => pagesIn(pages).find((p) => p.url().startsWith(docs.guide)),
=======
    // A connection made while the page is still coming can miss it for good, so each try makes a new one.
    let browser;
    try {
      const site = await until(
        async () => {
          await browser?.close();
          browser = await connect(join(folder(id), "pages"));
          return browser
            .contexts()
            .flatMap((c) => c.pages())
            .find((p) => p.url().startsWith(docs.guide));
        },
>>>>>>> origin/preview
        "the local website",
        30_000,
      );
      return await site.evaluate((v) => {
        const before = document.cookie;
        // biome-ignore lint/suspicious/noDocumentCookie: this is about a website's own storage
        if (v) document.cookie = `owner=${v}; max-age=3600`;
        return before;
      }, value);
    } finally {
<<<<<<< HEAD
      await pages.close();
=======
      await browser?.close();
>>>>>>> origin/preview
      await invoke("tab_close", { id: tab.id });
      await invoke("browser_hide_all");
    }
  };

  let avery;
  let orchard;
  await step("someone who is alone sees a mark without a name, and nothing asks", async () => {
    page = (await run.start({ agent: false, env })).ui;
    page.setDefaultTimeout(30_000);
    assert.equal(await button("Users, Me").innerText(), "");
    assert.ok(!existsSync(join(run.data, "users")));
    orchard = await project("Orchard");
    assert.equal(await cookie("first", orchard.id, "first"), "");
    await invoke("newtab_list_write", { kind: "notes", value: { text: "Prune in winter" } });
    await page.reload();
    await button("Resume Orchard").waitFor();
  });

  await step("a new user starts with the welcome and nothing of the first one", async () => {
    await button("Users, Me").click();
    await page.getByRole("menuitem", { name: "Add user" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Avery");
    await page.keyboard.press("Enter");
    const id = await until(() => saved().users[1]?.id, "Avery in the list");
    avery = id;
    await shot("added");
    await follow(id, () => button("Switch").click(), ".wl");
    await shot("welcome");
    assert.deepEqual(await projects(), []);
    const meadow = await project("Meadow");
    assert.equal(await cookie(id, meadow.id, "avery"), "");
    assert.equal(await invoke("newtab_list_read", { kind: "notes" }), null);
    await button("Skip all").click();
    await page.locator(".gr:not(.wl)").waitFor();
  });

  await step("the first user finds everything again", async () => {
    await button("Users, Avery").click();
    await follow("first", () => page.getByRole("menuitemradio", { name: "Me" }).click());
    assert.deepEqual(await projects(), ["Orchard"]);
    assert.match(await cookie("first", orchard.id), /owner=first/);
    const note = await invoke("newtab_list_read", { kind: "notes" });
    assert.equal(note.text, "Prune in winter");
    assert.ok(saved().users.find((u) => u.id === avery).used > 0);
  });

  await step("text typed a moment before a switch is kept", async () => {
    await button("Resume Orchard").click();
    await button("Customize new tab").click();
    const tray = page.getByRole("complementary", { name: "Customize new tab" });
    const add = tray.getByRole("button", { name: "Add Quick note" });
    if (await add.count()) await add.click();
    await tray.getByRole("button", { name: "Done" }).click();
    await page.getByRole("textbox", { name: "Note", exact: true }).fill("Bring the ladder");
    await page.getByRole("button", { name: "More", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Me", exact: true }).click();
    await follow(avery, () => page.getByRole("menuitemradio", { name: "Avery" }).click());
    assert.deepEqual(await projects(), ["Meadow"]);
    await follow(
      "first",
      () => change({ kind: "switch", id: "first", stop: false }).catch(() => {}),
      ".gr, .sh",
    );
    const kept = JSON.stringify(await invoke("sticky_list"));
    assert.match(kept, /Bring the ladder/);
  });

  await step("a restart for a setting stays with the same user", async () => {
    await change({ kind: "ask", on: true });
    await follow("first", () => invoke("app_restart").catch(() => {}), ".gr, .sh");
    assert.equal(await page.locator(".user-chooser").count(), 0);
    await quit();
  });

  await step(
    "a damaged list loses nobody, and a link goes to whoever says they are here",
    async () => {
      writeFileSync(join(run.data, "users.json"), "{ damaged");
      page = (await run.start({ agent: false, env, args: [docs.guide] })).ui;
      await page.getByRole("heading", { name: "Who is here?" }).waitFor();
      await page.getByText(/list of users was damaged/).waitFor();
      await shot("who-is-here");
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Me");
      await page.keyboard.press("ArrowDown");
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Avery");
      await follow(avery, () => page.keyboard.press("Enter"), ".sh");
      const urls = async () => {
        const all = await invoke("workspace_list");
        const tabs = await Promise.all(all.map((w) => invoke("tab_list", { workspaceId: w.id })));
        return tabs.flat().map((t) => t.url);
      };
      await until(async () => (await urls()).includes(docs.guide), "the link in a tab");
      await shot("link");
      await follow(
        "first",
        () => change({ kind: "switch", id: "first", stop: false }).catch(() => {}),
        ".gr, .sh",
      );
      assert.ok(!(await urls()).includes(docs.guide), "the link was opened twice");
    },
  );

  await step("the first user, the open one and unknown ones cannot be deleted", async () => {
    for (const id of ["first", "../..", "", "00000000-0000-4000-8000-000000000000"]) {
      await assert.rejects(change({ kind: "delete", id }), undefined, id);
      await assert.rejects(change({ kind: "switch", id, stop: true }), undefined, id);
    }
    assert.ok(existsSync(join(run.data, "nagi.db")));
  });

  await step("a deleted user goes to the Recycle Bin", async () => {
    const { users } = await change({ kind: "save", id: null, name: "Passing", symbol: "leaf" });
    const { id } = users.at(-1);
    await change({ kind: "delete", id });
    assert.ok(!existsSync(folder(id)));
    assert.deepEqual(
      saved().users.map((u) => u.name),
      ["Me", "Avery"],
    );
    // This empty folder is the test's own. Its name is an id made a moment ago, so nothing else
    // in the bin can be meant, and it does not stay there.
    const found = await powershell([
      "-Command",
      `$i = @((New-Object -ComObject Shell.Application).NameSpace(10).Items() | Where-Object { $_.Name -eq '${id}' });
       foreach ($x in $i) { $p = $x.Path; $f = Split-Path $p -Leaf;
         if ($f -like '$R*') { Remove-Item -LiteralPath $p; Remove-Item -Force -LiteralPath (Join-Path (Split-Path $p) ('$I' + $f.Substring(2))) } }
       $i.Count`,
    ]);
    assert.equal(found, "1");
  });

  await step("an agent at work is not stopped without a word, and is when told to", async () => {
    await quit();
    page = (await run.start({ env })).ui;
    await page.getByRole("heading", { name: "Who is here?" }).waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".gr, .sh").first().waitFor();
    if (await button("Resume Orchard").count()) await button("Resume Orchard").click();
    await page.locator(".sh").waitFor();
    if (!(await ui.composer().isVisible())) await button("Ask Nagi").click();
    await ui.say("[simulate: slow] When is the harvest?");
    await ui.stop().waitFor();
    const toAvery = async () => {
      await button("More").first().click();
      await page.getByRole("menuitem", { name: "Me", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Avery" }).click();
      await page.getByRole("dialog", { name: "Switch to Avery now?" }).waitFor();
    };
    await toAvery();
    await shot("busy");
    await button("Wait").click();
    await ui.stop().waitFor();
    assert.equal(saved().current, "first");
    await toAvery();
    await follow(avery, () => button("Stop and switch").click(), ".gr, .sh");
    assert.deepEqual((await projects()).includes("Orchard"), false);
  });

  if (page && !page.isClosed()) await quit().catch(() => {});
});

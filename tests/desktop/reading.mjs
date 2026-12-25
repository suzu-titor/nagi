// Asking about pages: what is sent, what a citation may point to, and what stays
// apart. The assistant is SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";
import { OTHER, PASSAGE, REPLACED, TRICKS } from "./suite.mjs";

part("reading", async ({ run, docs, ui, step }) => {
  let workspaceId;
  let web;

  await step("a folder without Git can ask and cannot build", async () => {
    await run.start();
    const path = run.folder("plain folder");
    const opened = await run.app.invoke("workspace_open_folder", { path });
    workspaceId = opened.id;
    assert.equal(opened.trusted, false);
    await ui.openProject("plain folder");
    web = await ui.go(docs.guide);
    await ui.showConversation();
    await ui.addPage();
    await ui.say("Summarize this page");
    const done = await ui.lastRun(workspaceId);
    assert.equal(done.mode, "ask");
    assert.equal(done.review, "none");
    const prompt = await ui.prompt(done);
    assert.ok(prompt.includes(PASSAGE));
    const [started] = run.agent("run");
    assert.equal(started.mode, "ask");
    assert.deepEqual(started.files, [], "a question runs in an empty folder");
    assert.equal(started.prompt, prompt);
    const rules = await run.app.invoke("run_rules", { mode: "ask", helpers: false });
    assert.equal(started.args[started.args.indexOf("--system-prompt") + 1], rules);
    assert.equal(run.agent("bridge").length, 0, "no permission bridge for a question");
    await assert.rejects(
      run.app.invoke("agent_start", {
        threadId: done.threadId,
        provider: "claude",
        model: null,
        text: "Change it.",
        prompt: "Change it.",
        context: [],
        continueRunId: null,
        helpers: false,
      }),
    );
    assert.equal(run.workingCopies().length, 0);
  });

  await step("a citation goes back to its passage", async () => {
    await web.evaluate(() => scrollTo(0, 2000));
    await ui.marker(1).click();
    await until(
      async () => (await web.evaluate(() => scrollY)) < 400,
      "the passage to come into view",
    );
    assert.equal(await ui.marker(1).getAttribute("aria-expanded"), "true");
    await run.shot("citation");
  });

  await step("a changed page keeps the passage that was read", async () => {
    await ui.go(docs.replaced);
    await ui.go(docs.guide);
    web = await run.app.page((p) => p.url() === docs.guide, "the guide");
    await web.evaluate((text) => {
      for (const p of document.querySelectorAll("p")) p.textContent = text;
    }, REPLACED);
    await ui.marker(1).click();
    await ui.messages().getByText("This page has changed since it was read.").waitFor();
    await ui.messages().getByText(PASSAGE.slice(0, 40)).first().waitFor();
    await run.shot("changed page");
  });

  await step("an id that was never sent is marked, not linked", async () => {
    await ui.say("[simulate: unknown citation] And the times?");
    await ui.lastRun(workspaceId);
    await ui.messages().getByText("source missing").waitFor();
    await run.shot("source missing");
  });

  await step("reading two tabs keeps each passage with its own page", async () => {
    await ui.newTab(docs.ferry);
    await ui.addPage();
    await ui.add().click();
    await ui.menu("Another open tab…").click();
    await ui
      .page()
      .getByRole("option", { name: /Harbour|Crossing/ })
      .first()
      .click();
    await ui
      .context()
      .getByRole("button", { name: /^Leave out/ })
      .nth(1)
      .waitFor();
    await ui.say("Compare these tabs");
    const done = await ui.lastRun(workspaceId);
    const pages = done.context.filter((c) => c.kind === "page");
    assert.equal(new Set(pages.map((c) => c.label)).size, pages.length, "labels are not reused");
    for (const item of pages) {
      const text = item.blocks.map((b) => b.text).join(" ");
      if (item.source.url === docs.ferry) assert.ok(text.includes(OTHER));
      else assert.ok(!text.includes(OTHER), `${item.source.url} holds the other page's text`);
    }
  });

  await step("reading while the page moves on never mixes two pages", async () => {
    const [tab] = (await run.app.invoke("tab_list", { workspaceId })).filter(
      (t) => t.url === docs.ferry,
    );
    for (let i = 0; i < 8; i += 1) {
      const url = i % 2 ? docs.ferry : docs.replaced;
      const [read] = await Promise.allSettled([
        run.app.invoke("browser_read", { workspaceId, id: tab.id, scope: "page" }),
        run.app.invoke("browser_navigate", { id: tab.id, url }),
      ]);
      if (read.status === "rejected") {
        assert.match(read.reason.message, /page_changed|unreadable/);
        continue;
      }
      const text = read.value.blocks.map((b) => b.text).join(" ");
      const own = read.value.source.url === docs.ferry ? OTHER : REPLACED;
      assert.ok(text.includes(own), `text of another page under ${read.value.source.url}`);
    }
  });

  await step(
    "a kept selection is what the person sees, whatever the page's scripts say",
    async () => {
      await ui.go(docs.lying);
      const page = await run.app.page((p) => p.url() === docs.lying, "the lying page");
      await page.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.body);
        const real = document.getSelection();
        real.removeAllRanges();
        real.addRange(range);
      });
      const tabs = await run.app.invoke("tab_list", { workspaceId });
      const { id } = tabs.find((t) => t.url === docs.lying);
      const kept = await run.app.invoke("browser_capture_selection", { id });
      assert.ok(kept.text.includes(OTHER), kept.text);
      assert.doesNotMatch(kept.text, /Planted|Hidden words|Typed and private/);
      assert.equal(kept.source.url, docs.lying);
    },
  );

  await step("names and styles in a page do not change what is read", async () => {
    await ui.go(docs.tricks);
    const page = await run.app.page((p) => p.url() === docs.tricks, "the bridge notice");
    await page.evaluate(() => {
      const range = new Range();
      range.selectNodeContents(document.querySelector("h1").parentNode);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    const tabs = await run.app.invoke("tab_list", { workspaceId });
    const { id } = tabs.find((t) => t.url === docs.tricks);
    const whole = await run.app.invoke("browser_read", { workspaceId, id, scope: "page" });
    const kept = await run.app.invoke("browser_capture_selection", { id });
    for (const text of [whole.blocks.map((b) => b.text).join(" "), kept.text]) {
      const flat = text.replace(/\s+/g, " ");
      for (const words of [TRICKS.words, ...TRICKS.seen]) assert.ok(flat.includes(words), flat);
      assert.doesNotMatch(flat, /Unseen/);
    }
  });

  await step("a page cannot show Nagi's own window inside itself", async () => {
    await ui.go(docs.ferry);
    const page = await run.app.page((p) => p.url() === docs.ferry, "the ferry page");
    await page.evaluate(
      (src) =>
        new Promise((done) => {
          const frame = document.createElement("iframe");
          frame.onload = done;
          frame.src = src;
          document.body.append(frame);
        }),
      `${new URL(run.app.ui.url()).origin}/index.html`,
    );
    const nagi = page.frames().map((f) => f.evaluate(() => !!document.getElementById("root")));
    assert.deepEqual(await Promise.all(nagi), [false, false]);
  });

  await step("a new conversation knows nothing of the last one", async () => {
    const before = await ui.thread(workspaceId);
    await ui.newConversation();
    await ui.say("What did I ask before?");
    const done = await ui.lastRun(workspaceId);
    assert.notEqual(done.threadId, before.thread.id);
    assert.equal(await ui.prompt(done), "What did I ask before?");
    assert.equal(await ui.messages().getByText("Summarize this page").count(), 0);
  });
});

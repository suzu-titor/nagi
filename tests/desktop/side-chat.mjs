// A small conversation beside a build that goes on: asked about a passage, told what the build
// has done so far, kept over a restart, put into the next message, and deleted.
// The assistant is SIMULATED.
import assert from "node:assert/strict";
import { until } from "./app.mjs";
import { part } from "./part.mjs";

part("side-chat", async ({ run, ui, step }) => {
  let project;
  let main;
  const page = () => ui.page();
  const button = (name) => page().getByRole("button", { name, exact: true });
  const side = () => page().getByRole("region", { name: "Side chat", exact: true });
  const box = () => page().getByRole("textbox", { name: "Ask in the side chat" });
  const list = () => run.app.invoke("side_list", { threadId: main });
  const open = (threadId) => run.app.invoke("thread_open", { workspaceId: project.id, threadId });
  /** Selects the first words of the build's reply, as a pointer would. */
  const select = () =>
    ui
      .messages()
      .locator(".cv-reply .cv-text p")
      .first()
      .evaluate((p) => {
        const range = document.createRange();
        range.selectNodeContents(p);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
  const answered = (n) =>
    until(
      async () => {
        const [first] = await list();
        const runs = first ? (await open(first.id)).runs : [];
        return runs.length === n && runs.at(-1).state === "done" && runs.at(-1);
      },
      `${n} answers in the side chat`,
      30_000,
    );

  await step("a passage is asked about while the build goes on", async () => {
    await run.start();
    project = await ui.openSample({ copies: false });
    await page().getByRole("radio", { name: "Build", exact: true }).first().click();
    await ui.say("Change the heading. [simulate: steer]", "Build");
    await until(() => run.agent("waiting").length === 1, "the build to listen", 30_000);
    main = (await ui.thread(project.id)).thread.id;
    await select();
    await button("Ask in side chat").click();
    await until(async () => (await box().inputValue()).startsWith("> SIMULATED"), "the passage");
    await run.shot("a passage to ask about");
    await box().press("End");
    await page().keyboard.type("Why the heading?");
    await page().keyboard.press("Enter");
    const answer = await answered(1);
    await side().getByRole("heading", { name: "Why the heading?" }).waitFor();
    assert.equal(answer.mode, "ask");
    const { text } = answer;
    assert.match(text, /^> SIMULATED[\s\S]*Why the heading\?$/);
    const prompt = await ui.prompt(answer);
    assert.ok(prompt.includes("Change the heading."), prompt);
    assert.ok(prompt.includes("This request is still being worked on."), prompt);
    assert.equal((await open(main)).runs.at(-1).state, "running");
    assert.equal((await open(main)).runs.length, 1);
    await run.shot("answered beside the build");
  });

  await step("it is not in the list, and is named after the question", async () => {
    const threads = await run.app.invoke("thread_list", { workspaceId: project.id });
    assert.equal(threads.length, 1);
    assert.deepEqual(
      (await list()).map((t) => t.title),
      ["Why the heading?"],
    );
  });

  await step("it is still there after a restart, and goes on", async () => {
    await run.close();
    await run.start();
    await ui.openProject(project.name);
    await side().getByRole("heading", { name: "Why the heading?" }).waitFor();
    await box().fill("And the page?");
    await box().press("Enter");
    const second = await answered(2);
    assert.equal(second.earlier.length, 1);
  });

  await step("what was said there goes along with the next message", async () => {
    await select();
    await button("Cite").click();
    await until(async () => (await ui.box("Build").inputValue()).startsWith("> "), "the words");
    await button("Add to message").click();
    await ui.box("Build").fill("Then do it. [simulate: session]");
    await run.shot("goes along");
    await ui.send().click();
    const done = await until(async () => {
      const last = (await open(main)).runs.at(-1);
      return last.text.startsWith("Then do it.") && last.state === "done" && last;
    }, "the build");
    assert.ok((await ui.prompt(done)).includes("And the page?"));
  });

  await step("it is deleted by itself, and with its conversation", async () => {
    await button("Delete this side chat").click();
    await button("Delete").click();
    await until(async () => (await list()).length === 0, "the side chat to be deleted");
    await box().fill("Once more.");
    await box().press("Enter");
    await answered(1);
    const [left] = await list();
    await run.app.invoke("thread_delete", { threadId: main });
    await assert.rejects(open(left.id), /not found/i);
  });
});

// Names the tests use to find things. The conversation's come from
// src/features/conversation. Those under "shell and notebook" are the ones to
// correct first if the window around it changes.
import assert from "node:assert/strict";
import { until } from "./app.mjs";

/** Everything here takes a running suite, so it keeps working across restarts. */
export function screen(run) {
  const page = () => run.app.ui;
  const button = (name, within = page()) => within.getByRole("button", { name, exact: true });
  const region = (name) => page().getByRole("region", { name, exact: true });

  const conversation = () => region("Conversation");
  const messages = () => page().getByRole("log", { name: "Messages" });
  const composer = () => region("Write a message");
  const box = (mode = "Ask") =>
    page().getByRole("textbox", {
      name: mode === "Ask" ? "Ask a question" : "What should change?",
    });
  const modeChoice = (name) =>
    page()
      .getByRole("radiogroup", { name: "What this message does" })
      .getByRole("radio", { name, exact: true });

  // A run is saved a moment after Send, so an earlier one must never answer for it.
  const answered = new Set();
  let sent = null;

  const self = {
    page,
    button,
    conversation,
    messages,
    composer,
    box,
    modeChoice,
    send: () => button("Send", composer()),
    stop: () => button("Stop", composer()),
    context: () => page().getByRole("list", { name: "Goes with this message" }),
    sources: () => region("Sources").last(),
    marker: (n) =>
      messages()
        .getByRole("link", { name: new RegExp(`^Source ${n}:`) })
        .last(),
    asks: () => region("Waiting for your permission").getByRole("alertdialog"),
    ask: (who = "This conversation") =>
      page().getByRole("alertdialog", { name: `${who} needs permission` }),
    proposal: () => region("Proposed changes").last(),
    add: () => button("Add", composer()),
    menu: (name) => page().getByRole("menuitem", { name, exact: true }),

    /** Chooses Ask or Build, writes and sends. */
    async say(text, mode = "Ask") {
      await modeChoice(mode).click();
      await box(mode).fill(text);
      sent = text.trim();
      await self.send().click();
    },
    /** Adds the page beside the conversation to the next message. */
    async addPage(what = "The whole page") {
      await self.add().click();
      await self.menu(what).click();
      await self.context().waitFor();
    },
    /** The newest run of the open conversation that is new here, once it is in `state`. */
    async lastRun(workspaceId, state = "done") {
      const found = await until(
        async () => {
          const last = (await self.thread(workspaceId))?.runs.at(-1);
          const mine = last && !answered.has(last.id) && (sent === null || last.text === sent);
          return mine && last.state === state && last;
        },
        `a ${state} run`,
        30_000,
      );
      answered.add(found.id);
      sent = null;
      return found;
    },
    /** The exact text a run was given. */
    prompt: (done) => run.app.invoke("run_prompt", { runId: done.id }),
    async thread(workspaceId) {
      const session = await run.app.invoke("session_load", { workspaceId });
      if (!session?.threadId) return null;
      return run.app.invoke("thread_open", { workspaceId, threadId: session.threadId });
    },

    // ----- shell and notebook ---------------------------------------------
    async openSample() {
      await button("Try a sample project").click();
      await page().waitForSelector(".sh");
      const [project] = await run.app.invoke("workspace_list");
      return project;
    },
    /** From the start screen. */
    async openProject(name) {
      const start = page().locator(".gr");
      if (!(await start.isVisible())) await self.command("close project");
      const project = page().locator(".gr-project .gr-row").filter({ hasText: name });
      // A folder that a test added on its own is listed from the next look on.
      if (!(await project.isVisible())) await page().reload();
      await project.click();
      await page().waitForSelector(".sh");
    },
    address: () => page().locator("#nagi-address"),
    async go(url) {
      await self.address().fill(url);
      await page().keyboard.press("Enter");
      const web = await run.app.page((p) => p.url() === url, url);
      await web.waitForLoadState();
      return web;
    },
    async newTab(url) {
      await self.address().focus();
      await page().keyboard.press("Control+t");
      return self.go(url);
    },
    /** Runs a command from Ctrl+K. */
    async command(words) {
      await self.address().focus();
      await page().keyboard.press("Control+k");
      await page().keyboard.type(words);
      await page().keyboard.press("Enter");
    },
    /** Shows the conversation beside whatever is open. */
    async showConversation() {
      if (!(await composer().isVisible())) await button("Ask Nagi").click();
      await composer().waitFor();
    },
    newConversation: () => self.command("new conversation"),
    layout: (name) =>
      page().getByRole("radiogroup", { name: "Layout" }).getByRole("radio", { name }),
    async showNotebook() {
      const notebook = region("Notebook");
      if (!(await notebook.isVisible())) await button("Notebook").click();
      await notebook.waitFor();
    },
    openNote: (title) => page().getByRole("button", { name: title }).first().click(),
    noteBody: () => page().getByRole("textbox", { name: "Note body" }),
    noteTitle: () => page().getByRole("textbox", { name: "Note title" }),
    /** Whatever the notebook asks after "Save to notebook": take its default. */
    async confirmSave() {
      const dialog = page().getByRole("dialog");
      if (await dialog.isVisible()) {
        await dialog
          .getByRole("button", { name: /save|insert|add/i })
          .first()
          .click();
      }
    },
  };
  return self;
}

export function noProblems(run) {
  assert.deepEqual(run.app.errors, [], "errors in the interface's console");
}

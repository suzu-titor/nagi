// Names the tests use to find things. The conversation's come from
// src/features/conversation. Those under "shell and notebook" are the ones to
// correct first if the window around it changes.
import assert from "node:assert/strict";
import { join } from "node:path";
import { powershell, until } from "./app.mjs";
import { loaded } from "./engine.mjs";

/** Every request for a yes or no: one that says who asks, or a card in a turn of Build. */
const ASKS = / asks$|^(Command|File change|Web request) approval$|^Permission request$/;

/** Everything here takes a running suite, so it keeps working across restarts. */
export function screen(run) {
  const page = () => run.app.ui;
  const button = (name, within = page()) => within.getByRole("button", { name, exact: true });
  const region = (name) => page().getByRole("region", { name, exact: true });

  const conversation = () => region("Conversation");
  const messages = () => region("Messages");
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
    /** The line that says what goes along of the page beside the conversation. */
    pageLine: () => composer().getByRole("group", { name: "Page beside this message" }),
    /** That line, once the page is part of the message. */
    pageAdded: () => composer().locator('.cv-page[data-state="goes"]'),
    /** Everything else that goes along. */
    context: () => page().getByRole("list", { name: "Goes with this message" }),
    sources: () => region("Sources").last(),
    marker: (n) =>
      messages()
        .getByRole("link", { name: new RegExp(`^Source ${n}:`) })
        .last(),
    /** Requests above the message box, and in Build also below the step that asked. */
    asks: () => page().getByRole("group", { name: ASKS }),
    ask: (who) => page().getByRole("group", { name: who ? `${who} asks` : ASKS, exact: !!who }),
    /** The two answers. Build has T3 Code's words for them. */
    yes: (within = page()) => within.getByRole("button", { name: /^(Allow once|Approve)$/ }),
    no: (within = page()) => within.getByRole("button", { name: /^(Don't allow|Decline)$/ }),
    proposal: () => region("Proposed changes").last(),
    add: () => button("Add to this message", composer()),
    menu: (name) => page().getByRole("menuitem", { name, exact: true }),

    /** Chooses Ask or Build. The box of Build builds unless it is told to only ask. */
    async mode(name) {
      await composer().waitFor();
      if (await composer().locator(".bc-box").count()) {
        if (await box(name).count()) return;
        if (name === "Build")
          return composer()
            .getByRole("button", { name: /^Only asks/ })
            .click();
        await self.add().click();
        return page().getByRole("menuitemradio", { name: "Only ask, change nothing" }).click();
      }
      await modeChoice(name).click();
    },
    /** Chooses Ask or Build, writes and sends. */
    async say(text, mode = "Ask") {
      await self.mode(mode);
      await box(mode).fill(text);
      sent = text.trim();
      await self.send().click();
    },
    /** The list of all conversations, in Build. */
    rail: () => page().getByRole("navigation", { name: "Conversations" }),
    railRow: (title, within = self.rail()) =>
      within.getByRole("button", { name: title, exact: true }),
    /** What a screen reader hears after the name of a row. */
    async railSays(title) {
      const id = await self.railRow(title).getAttribute("aria-describedby");
      return page().evaluate((id) => document.getElementById(id)?.textContent, id);
    },
    /** Something from the menu of a conversation in the rail, and then from the next menu. */
    async railDo(title, what, then) {
      await self.railRow(title).click({ button: "right" });
      await self.menu(what).click();
      if (then) await self.menu(then).click();
    },
    /** Which conversations the rail shows. */
    async railShow(what) {
      await self
        .rail()
        .getByRole("button", { name: /^Projects/ })
        .click();
      const sheet = page().getByRole("dialog", { name: "Filter projects and conversations" });
      await sheet
        .getByRole("group", { name: "Show" })
        .getByRole("button", { name: what, exact: true })
        .click();
      await page().keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
    },
    /** Something from the menu of the conversation beside a page. */
    async talkDo(what, then) {
      await button("More for this conversation").click();
      await self.menu(what).click();
      if (then) await self.menu(then).click();
    },
    /** Adds the page beside the conversation to the next message. */
    async addPage(what = "The whole page") {
      await self.add().click();
      await self.menu(what).click();
      const added = what.startsWith("Selected") ? / selected words$/ : /^Whole page,/;
      await self.pageLine().getByText(added).waitFor();
    },
    /** What Nagi may do with pages of the site that is open, from the page's line. */
    async allow(what) {
      await self
        .pageLine()
        .getByRole("button", { name: /^What Nagi may read/ })
        .click();
      await page().getByRole("menuitemradio", { name: what, exact: true }).click();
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
    /** The conversation that a mode comes back to: the one on screen, unless another is named. */
    async thread(workspaceId, mode) {
      const session = await run.app.invoke("session_load", { workspaceId });
      const threadId = session?.talks[mode ?? session.layout]?.threadId;
      return threadId ? run.app.invoke("thread_open", { workspaceId, threadId }) : null;
    },

    /**
     * Answers the Windows file dialog that is about to open: with `file` it takes
     * that path, without one it is cancelled. Returns the dialog's title.
     */
    answerDialog(file) {
      const args = ["-File", join(import.meta.dirname, "dialog.ps1")];
      args.push("-ProcessId", String(run.app.child.pid), ...(file ? ["-File", file] : []));
      return powershell(args);
    },

    // ----- settings -------------------------------------------------------
    settingsScreen: () => page().getByRole("dialog", { name: "Settings" }),
    /** Opens Settings at a category, from anywhere. Returns what that category holds. */
    async settings(category) {
      if (!(await self.settingsScreen().isVisible())) await page().keyboard.press("Control+,");
      await page()
        .getByRole("navigation", { name: "Settings categories" })
        .getByRole("button", { name: category, exact: true })
        .click();
      return self.settingsScreen().getByRole("region", { name: category, exact: true });
    },
    async closeSettings() {
      const screen = self.settingsScreen();
      if (await screen.isVisible()) await button("Close settings", screen).click();
      await screen.waitFor({ state: "detached" });
    },
    async setSwitch(category, name, on) {
      const shown = await self.settings(category);
      await shown.getByRole("switch", { name, exact: true }).setChecked(on);
    },
    async choose(category, name, option) {
      const shown = await self.settings(category);
      await shown.getByRole("combobox", { name, exact: true }).selectOption({ label: option });
    },
    async pick(category, group, option) {
      const shown = await self.settings(category);
      await shown
        .getByRole("radiogroup", { name: group })
        .getByRole("radio", { name: option, exact: true })
        .click();
    },
    /** Every choice on show in every category, as a person would read it. */
    async choices() {
      const all = {};
      const names = await page()
        .getByRole("navigation", { name: "Settings categories" })
        .getByRole("button")
        .allTextContents();
      for (const category of names) {
        const shown = await self.settings(category);
        all[category] = await shown.evaluate((root) =>
          [
            ...root.querySelectorAll(
              "select, input[type=checkbox], input[type=range], [role=radio]",
            ),
          ]
            .map((control) => {
              const group = control.closest("[role=radiogroup]")?.getAttribute("aria-label");
              const own =
                control.getAttribute("aria-label") ??
                control.labels?.[0]?.textContent ??
                control.textContent.trim();
              const value =
                control.type === "checkbox"
                  ? control.checked
                  : control.type === "range"
                    ? control.value
                    : (control.selectedOptions?.[0]?.text ?? control.getAttribute("aria-checked"));
              return `${group ? `${group}: ` : ""}${own} = ${value}`;
            })
            .sort(),
        );
      }
      return all;
    },

    // ----- shell and notebook ---------------------------------------------
    /**
     * Most tests are about changes that wait for a decision, so their builds work in
     * Nagi's own copy. Without `copies` they work where the person's would: in the folder.
     */
    async openSample({ copies = true } = {}) {
      if (copies) {
        const settings = await run.app.invoke("settings_load");
        const ai = { ...settings.ai, place: "copy" };
        await run.app.invoke("settings_save", { settings: { ...settings, ai } });
      }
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
      // A page that is there already loads again, and what was there before is not it.
      for (const p of await run.app.pagesNow()) {
        if (p.url() === url) await p.evaluate(() => (window.before = true)).catch(() => {});
      }
      await self.address().fill(url);
      // In the field itself: a new conversation may take the keyboard a moment later.
      await self.address().press("Enter");
      const fresh = (p) => p.evaluate(() => !window.before).catch(() => false);
      const web = await run.app.page(async (p) => p.url() === url && (await fresh(p)), url);
      await loaded(web);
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
    /** The keyboard goes to the message box a moment later, away from what is typed next. */
    async newConversation() {
      await self.address().focus();
      await self.command("new conversation");
      const writing = () => document.activeElement?.matches("textarea");
      await until(() => page().evaluate(writing), "the message box to have the keyboard");
    },
    layout: (name) =>
      page().getByRole("radiogroup", { name: "Layout" }).getByRole("radio", { name }),
    async showNotebook() {
      const notebook = region("Notebook");
      if (!(await notebook.isVisible())) await button("Notebook").click();
      await notebook.waitFor();
    },
    /** From the shelf, which lists books by name and number of pages. A book
     * opens at the page last read, so the list may not be needed. */
    async openNote(title, book = "Notes") {
      await region("Notebooks")
        .getByRole("button", { name: new RegExp(`^${book}, `) })
        .click();
      const list = page().getByRole("navigation", { name: "Pages" });
      const shown = async () =>
        (await self.noteTitle().isVisible()) && (await self.noteTitle().inputValue()) === title;
      await until(async () => (await list.isVisible()) || (await shown()), "the book to open");
      if (!(await shown())) await list.getByRole("button", { name: title }).click();
      await until(
        async () => (await self.noteTitle().inputValue()) === title,
        `the page "${title}"`,
      );
    },
    noteBody: () => page().getByRole("textbox", { name: "Page text" }),
    noteTitle: () => page().getByRole("textbox", { name: "Page title" }),
    /** Whatever the notebook asks after "Save to notebook": take its default. */
    async confirmSave() {
      const dialog = page().getByRole("dialog", { name: "Save to notebook" });
      await button("Save to notebook", dialog).click();
      await dialog.waitFor({ state: "detached" });
    },
  };
  return self;
}

export function noProblems(run) {
  assert.deepEqual(run.app.errors, [], "errors in the interface's console");
}

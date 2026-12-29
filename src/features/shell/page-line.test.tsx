// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { core, fillWindow, harbour, layOut, NOTICE, SILL, TIDES } from "./fake-core";

vi.mock("../../lib/ipc", async (original) =>
  (await import("./fake-core")).fakeIpc(original as never),
);

const { default: App } = await import("../../App");
await Promise.all([import("../conversation/Conversation"), import("../notebook/Notebook")]);
const { closeWorkspace, openWorkspace, session, settings } = await import("../../lib/app-state");
const { draft } = await import("../conversation/state");

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Ask a question" });
const line = () => screen.getByRole("group", { name: "Page beside this message" });
const says = (what: string | RegExp) =>
  waitFor(() => {
    const said = line().textContent ?? "";
    if (typeof what === "string") expect(said).toContain(what);
    else expect(said).toMatch(what);
  });
const type = (text: string) => fireEvent.input(box(), { target: { value: text } });
const send = async () => {
  await waitFor(() => expect((button("Send") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(box(), { key: "Enter" });
};
const asked = () => core.named("ask_start") as unknown as Sent[];
interface Sent {
  threadId: string;
  text: string;
  prompt: string;
  context: { kind: string; title: string; label: string; source: { url: string } }[];
}
const sent = async (count = 1): Promise<Sent> => {
  await waitFor(() => expect(asked()).toHaveLength(count));
  return asked().at(-1) as Sent;
};
const about = (request: Sent) => request.context.map((c) => [c.kind, c.source?.url]);
const reads = () => core.named("browser_read").map((r) => [r.id, r.scope]);
/** Longer than the line waits for someone who is typing. */
const settle = () => new Promise((done) => setTimeout(done, 650));
const answer = async (request: Sent, text = "Tides add up [S1.p1].") => {
  core.answer(request.threadId, text);
  await screen.findByText(new RegExp(text.slice(0, 12)));
};

/** The window with a page and the conversation beside it. */
async function open(ai: typeof core.ai = {}) {
  core.ai = ai;
  fillWindow(1440);
  render(() => <App panes={{}} />);
  await waitFor(() => expect(core.named("settings_load")).toHaveLength(1));
  await openWorkspace(harbour);
  await screen.findByRole("button", { name: "More" });
  for (const tab of core.tabs.filter((t) => t.workspaceId === harbour.id)) core.load(tab.id);
  fireEvent.click(button("Ask Nagi"));
  await screen.findByRole("textbox", { name: "Ask a question" });
  await waitFor(() => expect(button(/Claude Code/)).toBeTruthy());
}

beforeEach(() => {
  core.reset();
  layOut(() => 0);
});
afterEach(async () => {
  cleanup();
  await closeWorkspace();
});

describe("a question that was typed", () => {
  it("takes the page along when it is about the page, and shows that first", async () => {
    await open();
    await says("How tide predictions workAdded when you ask about it");
    expect(reads()).toEqual([]);
    type("Summarize this page.");
    await says("Whole page, 7 words");
    expect(asked()).toEqual([]);
    await send();
    const request = await sent();
    expect(about(request)).toEqual([["page", TIDES]]);
    expect(request.prompt).toContain("[S1.p1] A tide is a sum of waves.");
  });

  it("waits for the page when Send comes first", async () => {
    let go = () => {};
    await open();
    core.wait = new Promise((done) => {
      go = done;
    });
    type("What is this article about?");
    await send();
    await says("Reading…");
    await settle();
    expect(asked()).toEqual([]);
    expect(box().readOnly).toBe(true);
    go();
    expect(about(await sent())).toEqual([["page", TIDES]]);
  });

  it("waits for a page added by hand, also when the words do not mention it", async () => {
    let go = () => {};
    await open();
    core.wait = new Promise((done) => {
      go = done;
    });
    core.emit("browser:action", { tabId: "tides", action: "ask" });
    await waitFor(() => expect(reads()).toHaveLength(1));
    type("What are the times?");
    await send();
    await settle();
    expect(asked()).toEqual([]);
    go();
    expect(about(await sent())).toEqual([["page", TIDES]]);
  });

  it("sends nothing when a page added by hand can't be read", async () => {
    await open();
    core.wait = new Promise((_, fail) => setTimeout(() => fail(new Error("no text")), 200));
    core.emit("browser:action", { tabId: "tides", action: "ask" });
    await waitFor(() => expect(reads()).toHaveLength(1));
    type("What are the times?");
    await send();
    await settle();
    expect(asked()).toEqual([]);
    expect(box().value).toBe("What are the times?");
    await screen.findByText(/could not be read/);
  });

  it("goes without the page when it is about something else", async () => {
    await open();
    type("How many people live in Oslo?");
    await settle();
    await send();
    const request = await sent();
    expect(request.context).toEqual([]);
    // The page was looked at here to tell, once, and none of it went out.
    expect(reads()).toEqual([["tides", "page"]]);
    expect(request.prompt).not.toContain("sum of waves");
  });

  it("takes the page along for a question in the words of the page itself", async () => {
    core.pages[TIDES] = {
      title: "Growing things in a kitchen",
      text: ["Basil wants water every two days.", "Give basil its water in the morning."],
    };
    await open();
    type("How often does basil want water?");
    await send();
    expect((await sent()).prompt).toContain("Basil wants water every two days.");
  });

  it("does not look at mail or a bank to tell", async () => {
    await open();
    core.load("tides", "https://mail.google.com/mail/u/0");
    type("How often does basil want water?");
    await settle();
    await send();
    expect((await sent()).context).toEqual([]);
    expect(reads()).toEqual([]);
  });

  it("does not hand mail or a bank to a research unless it is added", async () => {
    await open();
    core.load("tides", "https://mail.google.com/mail/u/0");
    type("research this");
    await screen.findByText("Send starts a research");
    await settle();
    expect(reads()).toEqual([]);
    expect(draft().attachments).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Add it" }));
    await waitFor(() => expect(reads()).toHaveLength(1));
  });

  // Sent as those two words alone, and answered with "no page came through".
  it("takes the page along for a question typed in a hurry", async () => {
    await open();
    type("summarize page");
    await send();
    expect((await sent()).context).toHaveLength(1);
  });

  it("says when the page is not part of the question, and adds it on request", async () => {
    await open();
    type("How many people live in Oslo?");
    await says("Not part of this questionAdd it");
    fireEvent.click(screen.getByRole("button", { name: "Add it" }));
    await says("Whole page");
  });

  it("lets go of the page when the words change their subject", async () => {
    await open();
    type("Summarize this page");
    await says("Whole page");
    type("Write a page about tides");
    await says("Not part of this questionAdd it");
    expect(draft().attachments).toEqual([]);
  });

  it("sends nothing when the page can't be read, says why, and goes without it if told to", async () => {
    core.unreadable[TIDES] = "pdf_scanned";
    await open();
    type("Summarize this page");
    await send();
    await says(/is a scan, a picture without text/);
    expect(asked()).toEqual([]);
    expect(box().value).toBe("Summarize this page");
    expect(button("Paste text instead")).toBeTruthy();
    fireEvent.click(button("Send without it"));
    expect((await sent()).context).toEqual([]);
  });

  it("takes pasted text as the answer to a page that can't be read", async () => {
    core.unreadable[TIDES] = "unreadable";
    await open();
    type("Summarize this page");
    await says(/has no text that Nagi can read/);
    fireEvent.click(button("Paste text instead"));
    const paste = screen.getByRole("textbox", { name: "Text to add" });
    fireEvent.input(paste, { target: { value: "The tide turns at noon." } });
    fireEvent.click(button("Add text"));
    await send();
    const request = await sent();
    expect(request.context.map((c) => c.kind)).toEqual(["note"]);
    expect(request.prompt).toContain("The tide turns at noon.");
  });

  it("can be sent without the page, which then stays off this message only", async () => {
    await open();
    type("Summarize this page");
    await says("Whole page");
    fireEvent.click(button("Leave out How tide predictions work"));
    await says("Left out of this message");
    type("Summarize this page, please");
    await settle();
    expect(draft().attachments).toEqual([]);
    await send();
    const request = await sent();
    expect(request.context).toEqual([]);
    await answer(request, "Which page?");
    type("Summarize this page");
    await says("Whole page");
  });

  it("says that no page is open instead of sending a question about one", async () => {
    core.tabs[0] = core.tab("tides", "harbour", "nagi:newtab");
    await open();
    core.load("tides", "nagi:newtab");
    type("Summarize this page");
    await send();
    await says(/No page is open here.*Send without it/);
    expect(asked()).toEqual([]);
  });
});

describe("going to another page", () => {
  it("takes the page that is open when the question is sent", async () => {
    await open();
    type("Summarize this page");
    await says("Whole page");
    core.load("tides", SILL);
    await says("The harbour sill");
    await send();
    const request = await sent();
    expect(about(request)).toEqual([["page", SILL]]);
    expect(request.prompt).not.toContain("sum of waves");
  });

  it("reads a page again that has changed since, and sends one reading of it", async () => {
    await open();
    type("Summarize this page");
    await says("Whole page, 7 words");
    core.pages[TIDES] = { title: "How tide predictions work", text: ["Predictions are paused."] };
    await send();
    const request = await sent();
    expect(about(request)).toEqual([["page", TIDES]]);
    expect(request.prompt).toContain("Predictions are paused.");
    expect(request.prompt).not.toContain("sum of waves");
  });
});

describe("with every question", () => {
  it("adds the page, shows it before Send, and does not send an unchanged one twice", async () => {
    await open({ pages: "always" });
    await says("Added to every question");
    expect(reads()).toEqual([]);
    type("How many waves?");
    await says("Whole page, 7 words");
    await send();
    const first = await sent();
    expect(about(first)).toEqual([["page", TIDES]]);
    await answer(first);

    type("And at night?");
    await says("Sent before");
    await send();
    const second = await sent(2);
    expect(second.context.map((c) => c.label)).toEqual(["S1"]);
    await answer(second, "The same at night [S1.p1].");

    core.load("tides", SILL);
    type("And here, what dries?");
    await says("The harbour sillWhole page");
    await send();
    const third = await sent(3);
    expect(about(third)).toEqual([
      ["page", TIDES],
      ["page", SILL],
    ]);
  });

  it("says once that a page can't be read and then lets the question go", async () => {
    core.unreadable[TIDES] = "unreadable";
    await open({ pages: "always" });
    type("How tall are waves?");
    await says(/has no text that Nagi can read/);
    await send();
    expect((await sent()).context).toEqual([]);
  });

  it("leaves a build alone", async () => {
    await open({ pages: "always" });
    const does = screen.getByRole("radiogroup", { name: "What this message does" });
    fireEvent.click(within(does).getByRole("radio", { name: "Build" }));
    const change = screen.getByRole("textbox", { name: "What should change?" });
    fireEvent.input(change, { target: { value: "Make this page responsive" } });
    await settle();
    expect(reads()).toEqual([]);
    fireEvent.input(change, { target: { value: "Build what this page describes" } });
    await says("Whole page, 7 words");
  });
});

describe("a site that is turned off", () => {
  it("is never read, and one press turns it on again", async () => {
    await open({ pages: "always", sites: { "example.com": "never" } });
    await says("Nagi does not read this site");
    type("Summarize this page");
    await says(/is on a site you told Nagi not to read/);
    await send();
    await settle();
    expect(asked()).toEqual([]);
    expect(reads()).toEqual([]);
    fireEvent.click(button("Let Nagi read tides.example.com"));
    await says("Whole page");
    expect(settings()?.ai.sites).toEqual({ "example.com": "ask" });
  });

  it("can be chosen from the line, and takes the page off at once", async () => {
    await open();
    type("Summarize this page");
    await says("Whole page");
    fireEvent.click(button("What Nagi may read on tides.example.com"));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Never read them" }));
    await says(/is on a site you told Nagi not to read/);
    expect(draft().attachments).toEqual([]);
    expect(settings()?.ai.sites).toEqual({ "tides.example.com": "never" });
  });
});

describe("selected text", () => {
  it("is what “explain this” is about, unless the person wants the page", async () => {
    core.selected.tides = "a sum of waves";
    await open();
    type("Explain this");
    await says("4 selected words");
    fireEvent.click(button("Use the whole page"));
    await says("Whole page, 7 words");
    await send();
    expect(about(await sent())).toEqual([["page", TIDES]]);
  });

  it("stays out of it when that is turned off", async () => {
    core.selected.tides = "a sum of waves";
    await open({ useSelection: false });
    type("Explain this");
    await says("Whole page");
    expect(reads()).toEqual([["tides", "page"]]);
  });

  it("has to be there for a question about a passage", async () => {
    await open();
    type("Explain this passage");
    await send();
    await says(/Nothing is selected on the page/);
    expect(asked()).toEqual([]);
    fireEvent.click(button("Use the whole page"));
    await says("Whole page");
  });
});

describe("comparing with other tabs", () => {
  it("takes the only other tab", async () => {
    core.tabs = core.tabs.filter((t) => t.id !== "notice");
    await open();
    type("Compare this page with my other open tab");
    await waitFor(() => expect(draft().attachments).toHaveLength(2));
    await send();
    expect(about(await sent())).toEqual([
      ["page", TIDES],
      ["page", SILL],
    ]);
  });

  it("asks which one when there are several, and keeps the person's words", async () => {
    await open();
    type("Compare this page with my other open tab");
    await send();
    await says(/Several other tabs are open/);
    expect(asked()).toEqual([]);
    fireEvent.click(button("Choose tabs…"));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Notices/ }));
    fireEvent.click(button("Compare 2 tabs"));
    await waitFor(() => expect(draft().attachments).toHaveLength(2));
    expect(box().value).toBe("Compare this page with my other open tab");
    expect(line().textContent).not.toMatch(/Several other tabs/);
    await send();
    expect(about(await sent())).toEqual([
      ["page", TIDES],
      ["page", NOTICE],
    ]);
  });
});

describe("what comes after the answer", () => {
  it("saves the findings with one press, with their sources", async () => {
    await open();
    type("Save the important findings into my notebook");
    await send();
    await answer(await sent(), "Tides are waves [S1.p1].");
    fireEvent.click(await screen.findByRole("button", { name: "Save to notebook" }));
    await screen.findByText(/Saved to your notebook, with its sources/);
    const [made] = core.named("note_create");
    expect(made).toMatchObject({
      title: "How tide predictions work",
      sources: [{ url: TIDES, excerpt: "A tide is a sum of waves." }],
    });
    expect(made?.body).toMatch(/^Tides are waves\[\^[a-z0-9]+\]\.$/);
  });

  it("carries a plan on in Build, and starts nothing", async () => {
    await open();
    type("Turn this documentation into an implementation plan");
    await send();
    await answer(await sent(), "First read the tables [S1.p1].");
    fireEvent.click(await screen.findByRole("button", { name: "Build from this" }));
    const sheet = within(await screen.findByRole("dialog", { name: "Start a build" }));
    expect(sheet.getByText(/First read the tables/, { selector: "pre" })).toBeTruthy();
    expect(session.layout).toBe("browse");
    expect(core.named("agent_start")).toEqual([]);
    fireEvent.click(sheet.getByRole("button", { name: "Cancel" }));
  });

  it("offers nothing after an ordinary question", async () => {
    await open();
    type("Summarize this page");
    await send();
    await answer(await sent());
    expect(document.querySelector(".cv-offer")).toBeNull();
    expect(screen.queryByText("Save somewhere else…")).toBeNull();
  });
});

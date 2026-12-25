// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Backend, backend, notebook, page, prepareDom, project, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { setSession, setWorkspace } from "../../lib/app-state";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { call } from "../../lib/ipc";
import { conversation, openThread, showWorkspace, startTask } from "../conversation";
import { receive, setConversation, setProviders } from "../conversation/state";
import { replyForPage, resetAsks } from "./asks";
import { liveEditor } from "./editor/PageEditor";
import { Notebook } from "./Notebook";

prepareDom();
const built = vi.fn();
const BODY = "Before.\n\nThe tide turns twice.[^aaaaaa]\n\nAfter.";
const PASSAGE = "The tide turns twice.[^aaaaaa]";
let count = 0;

async function open(
  earlier: Partial<AgentRun>[] = [],
  body = BODY,
): Promise<{ native: Backend; id: string }> {
  count += 1;
  const id = `n${count}`;
  const book = `b${count}`;
  const native = backend(
    [notebook(book)],
    [page(id, body, { notebookId: book, sources: [source("aaaaaa")] })],
  );
  for (const run of earlier) {
    const target = { noteId: id, original: PASSAGE, action: "rewrite", outcome: "open" } as const;
    const base = { context: [], message: null, approvals: [], transcript: [], seq: 0, text: "" };
    native.runs.push({ id: `old-${count}`, target, state: "done", ...base, ...run } as AgentRun);
  }
  vi.mocked(call).mockImplementation(native.call as unknown as typeof call);
  setWorkspace(project("w1"));
  setSession({ openNotebookId: book, openNoteId: id });
  await openThread("t1");
  render(() => (
    <Notebook
      workspaceId="w1"
      full={false}
      onFull={() => {}}
      onOpenUrl={() => {}}
      onBuild={built}
    />
  ));
  await screen.findByRole("textbox", { name: "Page text" });
  return { native, id };
}

const view = () => {
  const now = liveEditor();
  if (!now) throw new Error("No editor");
  return now;
};
const doc = () => view().state.doc.toString();
const button = (name: string) => screen.findByRole("button", { name });
const select = (passage: string) => {
  const from = doc().indexOf(passage);
  view().dispatch({ selection: { anchor: from, head: from + passage.length } });
};
const ask = async (action: string, native: Backend, passage = PASSAGE) => {
  select(passage);
  fireEvent.click(await button(action));
  await waitFor(() => expect(native.runs).toHaveLength(1));
  await waitFor(() => expect(conversation.open?.runs).toHaveLength(1));
  return native.runs[0] as AgentRun;
};
const reply = (run: AgentRun, text: string) => {
  const event = { runId: run.id, threadId: "t1", at: 2 };
  receive({ ...event, kind: "text", seq: 1, text });
  receive({ ...event, kind: "state", seq: 2, state: "done", message: null });
};

describe("asking Nagi in a page", () => {
  beforeEach(() => {
    resetAsks();
    built.mockReset();
  });

  it("sends only the selected part and the sources it cites, and changes nothing", async () => {
    const { native, id } = await open();
    const run = await ask("Rewrite", native);
    expect(run.context).toEqual([
      {
        kind: "note",
        id: expect.stringMatching(new RegExp(`^${id}:.`)),
        title: id,
        content: PASSAGE,
        sources: [source("aaaaaa")],
        part: true,
      },
    ]);
    expect(run.target).toEqual({
      noteId: id,
      original: PASSAGE,
      action: "rewrite",
      outcome: "open",
    });
    reply(run, "Two tides a day.[^aaaaaa]");
    await button("Replace");
    expect(doc()).toBe(BODY);
  });

  it("replaces only the passage, keeps what was typed while waiting, and undoes in one step", async () => {
    const { native, id } = await open();
    const run = await ask("Rewrite", native);
    view().dispatch({ changes: { from: 0, insert: "Typed first. " }, userEvent: "input.type" });
    reply(run, "Two tides a day.[^aaaaaa]");
    view().dispatch({
      changes: { from: doc().length, insert: " Typed last." },
      userEvent: "input.type",
    });
    const waiting = doc();
    fireEvent.click(await button("Replace"));
    expect(doc()).toBe("Typed first. Before.\n\nTwo tides a day.[^aaaaaa]\n\nAfter. Typed last.");
    await waitFor(() =>
      expect(native.called("run_set_outcome")).toEqual([{ runId: run.id, outcome: "replaced" }]),
    );
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.keyDown(view().contentDOM, { key: "z", ctrlKey: true });
    expect(doc()).toBe(waiting);
    expect(id).toBeTruthy();
  });

  it("refuses to replace a passage that changed, and can still insert below", async () => {
    const { native } = await open();
    const run = await ask("Rewrite", native);
    const at = doc().indexOf("twice");
    view().dispatch({
      changes: { from: at, to: at + 5, insert: "once" },
      userEvent: "input.type",
    });
    reply(run, "Two tides a day.");
    // Not even when something presses it all the same.
    const replace = (await button("Replace")) as HTMLButtonElement;
    replace.disabled = false;
    fireEvent.click(replace);
    replace.disabled = true;
    expect(doc()).toContain("The tide turns once.");
    expect(
      await screen.findByText(
        "You changed this passage since you asked. Insert the reply below it instead.",
      ),
    ).toBeTruthy();
    expect((await button("Replace")).hasAttribute("disabled")).toBe(true);
    fireEvent.click(await button("Insert below"));
    expect(doc()).toBe("Before.\n\nThe tide turns once.[^aaaaaa]\n\nTwo tides a day.\n\nAfter.");
  });

  it("loses nothing when someone types in the passage while the reply is under it", async () => {
    const { native } = await open();
    await ask("Rewrite", native, "Before.");
    view().dispatch({ selection: { anchor: 0 } });
    // As a browser does it: the text on the page changes, and the editor reads it back.
    view().domAtPos(1).node.nodeValue = "OBefore.";
    await waitFor(() => expect(doc()).not.toBe(BODY));
    expect(doc()).toBe(`O${BODY}`);
  });

  it("allows it again once the change is undone", async () => {
    const { native } = await open();
    const run = await ask("Rewrite", native);
    reply(run, "Two tides a day.");
    const at = doc().indexOf(PASSAGE);
    view().dispatch({ changes: { from: at, to: at + PASSAGE.length }, userEvent: "delete" });
    expect((await button("Replace")).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(view().contentDOM, { key: "z", ctrlKey: true });
    await waitFor(async () =>
      expect((await button("Replace")).hasAttribute("disabled")).toBe(false),
    );
  });

  it("does not take a twin of the passage for it, changed or deleted", async () => {
    const { native } = await open([], "Buy milk.\n\nBuy milk.\n\nEnd.");
    const run = await ask("Rewrite", native, "Buy milk.");
    view().dispatch({ changes: { from: 4, insert: "oat " }, userEvent: "input.type" });
    reply(run, "Get milk.");
    expect((await button("Replace")).hasAttribute("disabled")).toBe(true);
    // Its twin moves up into its place.
    view().dispatch({ changes: { from: 0, to: 15 }, userEvent: "delete" });
    expect(doc()).toBe("Buy milk.\n\nEnd.");
    expect((await button("Replace")).hasAttribute("disabled")).toBe(true);
    for (const _ of [1, 2]) fireEvent.keyDown(view().contentDOM, { key: "z", ctrlKey: true });
    expect(doc()).toBe("Buy milk.\n\nBuy milk.\n\nEnd.");
    fireEvent.click(await button("Replace"));
    expect(doc()).toBe("Get milk.\n\nBuy milk.\n\nEnd.");
  });

  it("knows the passage again when one undo takes back a deletion and what was typed after it", async () => {
    const { native } = await open();
    const run = await ask("Rewrite", native);
    reply(run, "Two tides a day.");
    const at = doc().indexOf(PASSAGE);
    const typed = { from: at, to: at + PASSAGE.length, insert: "Something else" };
    view().dispatch({ changes: typed, userEvent: "input" });
    expect((await button("Replace")).hasAttribute("disabled")).toBe(true);
    view().dispatch({ changes: { from: 0, to: doc().length, insert: BODY }, userEvent: "undo" });
    fireEvent.click(await button("Replace"));
    expect(doc()).toBe("Before.\n\nTwo tides a day.\n\nAfter.");
  });

  it("leaves nothing selected, so the reply under the passage is not painted too", async () => {
    const { native } = await open();
    await ask("Rewrite", native);
    expect(view().state.selection.main.empty).toBe(true);
    expect(document.querySelector(".nb-asked")?.textContent).toContain("The tide turns twice.");
  });

  it("saves a new source together with the reply that cites it", async () => {
    const { native, id } = await open();
    const run = await ask("Rewrite", native);
    const web = {
      kind: "page",
      id: "c1",
      label: "S1",
      title: "Moon",
      source: { url: "https://example.com/moon", title: "Moon", capturedAt: 1 },
      blocks: [{ id: "p1", kind: "paragraph", level: null, text: "The moon pulls." }],
      omitted: { truncated: false, frames: 0, fields: 0 },
    } as unknown as ContextAttachment;
    setConversation("open", "runs", 0, "context", [web]);
    reply(run, "Two tides a day.[S1.p1]");
    fireEvent.click(await button("Replace"));
    await flushAll();
    const saved = native.note(id);
    const added = saved.sources.find((s) => s.excerpt === "The moon pulls.");
    expect(added).toBeTruthy();
    expect(saved.body).toBe(`Before.\n\nTwo tides a day.[^${added?.id}]\n\nAfter.`);
  });

  it("shows a finished reply again after a restart, and says why another did not finish", async () => {
    const text = [{ kind: "text" as const, text: "Two tides a day." }];
    const { native } = await open([
      { transcript: text },
      { id: "cut", state: "interrupted", transcript: [] },
    ]);
    expect(await button("Replace")).toBeTruthy();
    expect(await screen.findByText("Nagi closed before this reply was finished.")).toBeTruthy();
    const [first] = await screen.findAllByRole("button", { name: "Dismiss" });
    fireEvent.click(first as HTMLElement);
    await waitFor(() => expect(native.called("run_set_outcome")).toHaveLength(1));
    expect(doc()).toBe(BODY);
  });

  it("keeps a question that could not be sent, and sends it on another try", async () => {
    const { native } = await open();
    native.failing.add("ask_start");
    select(PASSAGE);
    fireEvent.click(await button("Ask Nagi"));
    const field = await screen.findByRole("textbox", { name: "Your question about this part" });
    fireEvent.input(field, { target: { value: "Is that true everywhere?" } });
    fireEvent.click(await button("Ask"));
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    native.failing.clear();
    fireEvent.click(await button("Try again"));
    await waitFor(() => expect(native.runs[0]?.text).toBe("Is that true everywhere?"));
  });

  it("says who a question goes to, before and after it is sent", async () => {
    setProviders(null);
    const { native } = await open();
    await waitFor(() => expect(native.called("agent_providers")).toHaveLength(1));
    select(PASSAGE);
    const bar = await screen.findByRole("toolbar", { name: "Selected text" });
    const said = bar.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(said)?.textContent).toBe("Goes to Claude Code");
    fireEvent.click(await button("Rewrite"));
    const reply = await screen.findByRole("region", { name: "Rewritten passage" });
    expect(reply.querySelector("header")?.textContent).toContain("Claude Code");
    expect(native.called("ask_start")[0]?.provider).toBe("claude");
  });

  it("still has a reply after a restart when another conversation is open", async () => {
    const text = [{ kind: "text" as const, text: "Two tides a day." }];
    const elsewhere = { transcript: text, threadId: "t7", provider: "claude" as const };
    const decided = { ...elsewhere, id: "done", threadId: "t8" };
    const { native, id } = await open([elsewhere, decided]);
    (native.runs[1] as { target: { outcome: string } }).target.outcome = "dismissed";
    expect(screen.queryByRole("button", { name: "Replace" })).toBeNull();
    // What the app does when a project opens.
    await showWorkspace();
    fireEvent.click(await button("Replace"));
    expect(doc()).toBe("Before.\n\nTwo tides a day.\n\nAfter.");
    await waitFor(() =>
      expect(native.called("run_set_outcome")).toEqual([
        { runId: native.runs[0]?.id, outcome: "replaced" },
      ]),
    );
    // Looked into once each, and never opened.
    expect(conversation.open?.thread.id).toBe("t1");
    const read = native.called("thread_open").map((a) => a.threadId);
    expect(read.filter((t) => t !== "t1").sort()).toEqual(["t7", "t8"]);
    expect(native.note(id)).toBeTruthy();
  });

  it("waits with a reply from another conversation until it is complete", async () => {
    const elsewhere = { state: "running" as const, threadId: "t7", provider: "claude" as const };
    const { native } = await open([elsewhere]);
    await showWorkspace();
    await new Promise((done) => setTimeout(done, 50));
    expect(native.called("thread_open").some((a) => a.threadId === "t7")).toBe(false);
    const run = native.runs[0] as AgentRun;
    Object.assign(run, { state: "done", transcript: [{ kind: "text", text: "All of it." }] });
    const state = { kind: "state", state: "done", message: null } as const;
    receive({ runId: run.id, threadId: "t7", at: 2, seq: 9, ...state });
    fireEvent.click(await button("Replace"));
    expect(doc()).toBe("Before.\n\nAll of it.\n\nAfter.");
  });

  it("prepares a build from a brief without starting anything", async () => {
    const { native, id } = await open();
    const run = await ask("Turn into a brief", native);
    reply(run, "**Goal**\n\nShow both tides.");
    // The selection bar is gone, so this is the proposal's own button.
    fireEvent.click(await button("Build from this"));
    expect(built).toHaveBeenCalledOnce();
    expect(conversation.open?.draft.mode).toBe("ask");
    setSession("layout", "build");
    await startTask();
    await waitFor(() => expect(conversation.open?.draft.mode).toBe("build"));
    expect(conversation.open?.draft.attachments[0]).toMatchObject({
      title: `Brief from ${id}`,
      content: "**Goal**\n\nShow both tides.",
    });
    expect(native.called("agent_start")).toEqual([]);
  });

  it("brings a new proposal into view when it appears below the fold", async () => {
    const { native } = await open();
    const scroller = document.querySelector<HTMLElement>(".nb-scroll");
    expect(scroller).toBeTruthy();
    if (!scroller) return;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === scroller) return new DOMRect(0, 0, 400, 300);
        if (this.classList.contains("nb-proposal")) return new DOMRect(0, 360, 380, 120);
        return new DOMRect(0, 0, 0, 0);
      });
    try {
      await ask("Rewrite", native);
      await waitFor(() => expect(scroller.scrollTop).toBe(196));
    } finally {
      rectSpy.mockRestore();
    }
  });

  it.each([
    { what: "follows a reply that grows", key: null, top: 196 },
    { what: "stays with someone who writes on while a reply grows", key: "a", top: 0 },
  ])("$what", async ({ key, top }) => {
    const { native } = await open();
    const scroller = document.querySelector<HTMLElement>(".nb-scroll") as HTMLElement;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this === scroller) return new DOMRect(0, 0, 400, 300);
        if (this.classList.contains("nb-proposal")) return new DOMRect(0, 360, 380, 120);
        return new DOMRect(0, 0, 0, 0);
      });
    try {
      const run = await ask("Rewrite", native);
      await waitFor(() => expect(scroller.scrollTop).toBe(196));
      scroller.scrollTop = 0;
      const text = document.querySelector(".cm-content") as HTMLElement;
      if (key) fireEvent.keyDown(text, { key });
      reply(run, "Two tides a day.");
      await button("Replace");
      await new Promise((done) => setTimeout(done, 100));
      expect(scroller.scrollTop).toBe(top);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("leaves the scroll position alone for a waiting reply from before", async () => {
    const text = [{ kind: "text" as const, text: "Two tides a day." }];
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("nb-scroll")) return new DOMRect(0, 0, 400, 300);
        if (this.classList.contains("nb-proposal")) return new DOMRect(0, 360, 380, 120);
        return new DOMRect(0, 0, 0, 0);
      });
    try {
      await open([{ transcript: text }]);
      await button("Replace");
      await new Promise((done) => requestAnimationFrame(() => done(undefined)));
      const scroller = document.querySelector<HTMLElement>(".nb-scroll");
      expect(scroller?.scrollTop).toBe(0);
    } finally {
      rectSpy.mockRestore();
    }
  });
});

describe("turning a reply into page text", () => {
  const web = {
    kind: "page",
    id: "c1",
    label: "S1",
    source: { url: "https://example.com/aaaaaa", title: "Page", capturedAt: 1 },
    blocks: [
      { id: "p1", kind: "paragraph", level: null, text: "Passage aaaaaa" },
      { id: "p2", kind: "paragraph", level: null, text: "Another passage" },
    ],
  } as unknown as ContextAttachment;

  it("saves what it cites, reuses a source the page has, and drops made-up markers", () => {
    const have = [source("aaaaaa")];
    const { body, sources } = replyForPage(
      "Old [S1.p1]. New [S1.p2]. Never sent [S9.p1]. Made up.[^zzzzzz]",
      [web],
      have,
    );
    expect(sources.map((s) => s.excerpt)).toEqual(["Another passage"]);
    expect(body).toBe(`Old[^aaaaaa]. New[^${sources[0]?.id}]. Never sent. Made up.`);
  });
});

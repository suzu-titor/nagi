// @vitest-environment jsdom
/** Going from page to page. */
import { fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { setSession } from "../../lib/app-state";
import type { AgentRun } from "../../lib/contracts";
import { flushAll } from "../../lib/flush";
import { conversation, openThread } from "../conversation";
import { receive } from "../conversation/state";
import { asks, resetAsks } from "./asks";
import { doc, editor, ids, pause, showPane, type } from "./test-pane";

prepareDom();

const cited = (id: string, key: string, book: string) =>
  page(id, `Claim ${key}.[^${key}]`, { notebookId: book, sources: [source(key)] });

describe("changing page", () => {
  beforeEach(() => resetAsks());

  /** Asks for a rewrite of the first page's text. */
  const asked = async () => {
    const { b, p, q } = ids();
    const { native } = showPane(
      [notebook(b)],
      [cited(p, "aaaaaa", b), page(q, "Other page.", { notebookId: b })],
      { book: b, note: p },
    );
    await openThread("t1");
    (await editor()).dispatch({ selection: { anchor: 0, head: 5 } });
    fireEvent.click(await screen.findByRole("button", { name: "Rewrite" }));
    await waitFor(() => expect(conversation.open?.runs).toHaveLength(1));
    await waitFor(() => expect(asks[0]?.runId).toBeTruthy());
    const run = native.runs[0] as AgentRun;
    const answer = () => {
      const event = { runId: run.id, threadId: "t1", at: 2 };
      receive({ ...event, kind: "text", seq: 1, text: "Fact" });
      receive({ ...event, kind: "state", seq: 2, state: "done", message: null });
    };
    const go = async (to: string) => {
      setSession({ openNoteId: to });
      await pause(20);
    };
    return { native, p, q, answer, go };
  };
  const reply = () => screen.queryByRole("region", { name: "Rewritten passage" });

  for (const when of ["before leaving", "while away", "after coming back"]) {
    it(`leaves a reply on its own page when it comes ${when}`, async () => {
      const { p, q, answer, go } = await asked();
      if (when === "before leaving") answer();
      await go(q);
      expect(reply()).toBeNull();
      if (when === "while away") answer();
      await go(p);
      if (when === "after coming back") answer();
      fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
      expect(doc()).toBe("Fact aaaaaa.[^aaaaaa]");
    });
  }

  it("never shows a reply in another page, however often it is opened", async () => {
    const { native, p, q, answer, go } = await asked();
    answer();
    for (const to of [q, p, q, p, q]) {
      await go(to);
      expect(reply() !== null).toBe(to === p);
    }
    await flushAll();
    expect(native.note(q).body).toBe("Other page.");
  });

  it("keeps every citation with its own page's sources while typing here and there", async () => {
    // Where an effect runs depends on what ran before it, so several ways through are walked.
    for (const steps of ["tsssss", "tsstss", "ttstts"]) {
      const { b, p, q } = ids();
      const { unmount } = showPane([notebook(b)], [cited(p, "aaaaaa", b), cited(q, "bbbbbb", b)], {
        book: b,
        note: p,
      });
      await editor();
      let at = p;
      for (const step of steps) {
        if (step === "t") await type(0, "x");
        else {
          at = at === p ? q : p;
          setSession({ openNoteId: at });
        }
        await pause(5);
        const label = `Source 1: Page ${at === p ? "aaaaaa" : "bbbbbb"}`;
        expect(screen.getByRole("button", { name: label })).toBeTruthy();
      }
      unmount();
    }
  });
});

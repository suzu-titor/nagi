// @vitest-environment jsdom
/** What was hidden from AI is not sent along again by itself. */
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRun, ContextAttachment } from "../../lib/contracts";
import { emptyDraft } from "./state";
import { nextTurn } from "./turn";
import { isUnseen, loadUnseen } from "./unseen";

const note = (id: string): ContextAttachment => ({
  ...{ kind: "note", id, title: id, content: "words", sources: [] },
});

afterEach(() => clearMocks());

describe("a notebook hidden from AI", () => {
  it("is known by whatever an attachment calls itself", async () => {
    mockIPC((command) => (command === "ai_unseen" ? ["secret", "book"] : null));
    await loadUnseen();
    for (const id of ["secret", "secret:k3x9", "notebook:book", "highlight:secret"]) {
      expect(isUnseen(note(id)), id).toBe(true);
    }
    for (const id of ["open", "thread:secret", "talk:secret"]) {
      expect(isUnseen(note(id)), id).toBe(false);
    }
  });

  it("is not carried into the next message of a conversation that had it", async () => {
    mockIPC((command) => (command === "ai_unseen" ? ["secret"] : null));
    await loadUnseen();
    const run = {
      ...{ id: "r1", mode: "ask", state: "done", text: "Look", transcript: [], review: "none" },
      context: [note("secret"), note("open")],
    } as unknown as AgentRun;
    const next = nextTurn([run], emptyDraft(), { unseen: isUnseen });
    expect(next.context.map((c) => c.id)).toEqual(["open"]);
  });
});

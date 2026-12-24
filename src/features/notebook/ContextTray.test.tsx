// @vitest-environment jsdom
import { render } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import type { ContextAttachment } from "../../lib/contracts";
import { ATTACHMENT_MIME } from "./attachments";
import { ContextTray } from "./ContextTray";
import { buildPrompt } from "./prompt";

vi.mock("../../lib/ipc", () => ({
  call: vi.fn(async () => [
    {
      id: "n1",
      workspaceId: "w1",
      title: "Kept passage",
      body: "Exact text",
      source: null,
      createdAt: 1,
      updatedAt: 1,
    },
  ]),
  AppError: class AppError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "AppError";
    }
  },
}));

const attachment: ContextAttachment = {
  kind: "note",
  id: "n1",
  title: "Kept passage",
  content: "Exact text",
  source: { url: "https://example.com", title: "Example", capturedAt: 1 },
};

describe("ContextTray", () => {
  it("shows attachment details, exact send text, and ignores malformed drops", async () => {
    let attachments: ContextAttachment[] = [attachment];
    const view = render(() => (
      <ContextTray
        workspaceId="w1"
        text="Please summarise"
        attachments={attachments}
        onAttachmentsChange={(next) => {
          attachments = next;
        }}
      />
    ));

    expect(view.getByText("Kept passage")).toBeTruthy();
    expect(view.getByText("Example")).toBeTruthy();
    expect(view.getByText("10 characters")).toBeTruthy();

    await view.getByRole("button", { name: "Show exact text" }).click();
    expect(view.getByText("Exact text")).toBeTruthy();

    await view.getByRole("button", { name: "Show exactly what will be sent" }).click();
    expect(view.container.querySelector(".tray-prompt")?.textContent).toBe(
      buildPrompt("Please summarise", [attachment]),
    );

    const tray = view.getByLabelText("Attachments");
    tray.dispatchEvent(
      Object.assign(new Event("drop", { bubbles: true }), {
        dataTransfer: {
          getData: (type: string) => (type === ATTACHMENT_MIME ? "{bad" : ""),
          types: [ATTACHMENT_MIME],
        },
        preventDefault() {},
      }),
    );
    expect(attachments).toEqual([attachment]);
  });

  it("attaches a note from the keyboard alternative", async () => {
    let attachments: ContextAttachment[] = [];
    const view = render(() => (
      <ContextTray
        workspaceId="w1"
        text=""
        attachments={attachments}
        onAttachmentsChange={(next) => {
          attachments = next;
        }}
      />
    ));
    await view.getByRole("button", { name: "Attach note" }).click();
    await view.getByRole("button", { name: "Kept passage" }).click();
    expect(attachments[0]?.title).toBe("Kept passage");
    expect(attachments[0]?.content).toBe("Exact text");
  });
});

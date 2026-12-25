// @vitest-environment jsdom
/** The choices under Research and notebooks in Settings, and what each of them does. */
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { open as chooseFolder } from "@tauri-apps/plugin-dialog";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notebook, page, prepareDom, source } from "./test-backend";

vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

import { setSession, setSettings, settings } from "../../lib/app-state";
import type { SelectionCapture, Settings } from "../../lib/contracts";
import { normalizeSettings } from "../../lib/settings";
import { keepSelection, WritingSettings } from "./index";
import { exportPages, notebooks } from "./pages";
import { editor, ids, showPane } from "./test-pane";

prepareDom();
beforeEach(() => setSettings(normalizeSettings(null)));

const choose = async (label: string, option: string) => {
  const field = (await screen.findByLabelText(label)) as HTMLSelectElement;
  await within(field).findByRole("option", { name: option });
  fireEvent.change(field, { target: { value: option } });
};
/** An open page that cites a source, with the settings beside it. */
function show() {
  const { b, c, p } = ids();
  const pane = showPane(
    [notebook(b, "w1", "Tides"), notebook(c, "w1", "Lights")],
    [page(p, "Claim.[^aaaaaa]", { notebookId: b, sources: [source("aaaaaa")] })],
    { book: b, note: p },
  );
  render(() => <WritingSettings />);
  return { ...pane, b, c, p };
}
const sheet = () => document.querySelector(".nb-sheet") as HTMLElement;
const mark = async () => within((await editor()).contentDOM).findByRole("button");

describe("writing settings", () => {
  it("change the font and the width of the page that is open", async () => {
    const { native } = show();
    await editor();
    expect([sheet().dataset.font, sheet().dataset.width]).toEqual(["sans", "regular"]);
    await choose("Notebook font", "Newsreader");
    await choose("Line width", "Wide");
    expect([sheet().dataset.font, sheet().dataset.width]).toEqual(["serif", "wide"]);
    await waitFor(() => expect(native.called("settings_save")).toHaveLength(2));
    const saved = native.called("settings_save").at(-1) as { settings: Settings };
    expect(normalizeSettings(saved.settings).writing).toMatchObject({
      ...{ font: "serif", width: "wide" },
    });
  });

  it("show citations by title, and leave the page's own text alone", async () => {
    show();
    expect((await mark()).textContent).toBe("1");
    await choose("Citations", "Titles");
    await waitFor(async () => expect((await mark()).textContent).toBe("Page aaaaaa"));
    expect((await editor()).state.doc.toString()).toBe("Claim.[^aaaaaa]");
  });

  it("send what is kept to the notebook chosen for this project", async () => {
    const { native, b, c } = show();
    await waitFor(() => expect(notebooks.length).toBe(2));
    const keep = () =>
      keepSelection({
        text: "Words.",
        source: { url: "https://example.com/", title: "Example", capturedAt: 1 },
      } as SelectionCapture);
    // The open page takes it, so there is none for this.
    setSession({ openNoteId: null });
    await choose("Default notebook", "Lights");
    await keep();
    await waitFor(() => expect(native.called("note_create")).toHaveLength(1));
    expect(native.called("note_create")[0]).toMatchObject({ notebookId: c });
    expect(settings()?.writing.defaultNotebooks).toEqual({ w1: c });
    await choose("Default notebook", "The one that is open");
    setSession({ openNotebookId: b, openNoteId: null });
    await keep();
    await waitFor(() => expect(native.called("note_create")).toHaveLength(2));
    expect(native.called("note_create")[1]).toMatchObject({ notebookId: b });
    expect(settings()?.writing.defaultNotebooks).toEqual({});
  });

  it("decide what exported pages say about their sources", async () => {
    const { native, b } = show();
    vi.mocked(chooseFolder).mockResolvedValue("C:/Exports");
    await choose("Sources in exported pages", "Leave them out");
    await exportPages("w1", b);
    expect(native.called("note_export")[0]).toMatchObject({ sources: "none" });
  });
});

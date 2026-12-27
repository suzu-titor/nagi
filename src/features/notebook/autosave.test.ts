import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageSource } from "../../lib/contracts";
import { AppError } from "../../lib/ipc";
import { type AutosaveStatus, createNoteAutosave, type NoteDraft } from "./autosave";

const draft = (id: string, body: string, workspaceId = "w") => ({
  id,
  workspaceId,
  title: id.toUpperCase(),
  body,
});
const cited: PageSource = { id: "abc123", url: "", title: "", capturedAt: 1, excerpt: "x" };

describe("createNoteAutosave", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("forgets only text that is saved, for when another window has changed the page", async () => {
    const save = vi.fn(async ({ id }: NoteDraft) => {
      if (id === "b") throw new Error("disk full");
    });
    const autosave = createNoteAutosave({ delayMs: 10, save });
    autosave.change(draft("a", "saved"));
    autosave.change(draft("b", "not saved"));
    await autosave.flush();
    autosave.change(draft("c", "being typed"));
    autosave.forget();
    expect(autosave.latest("a")).toBeNull();
    expect(autosave.latest("b")?.body).toBe("not saved");
    expect(autosave.latest("c")?.body).toBe("being typed");
  });

  it("does not let a late save overwrite newer typing", async () => {
    const releases: (() => void)[] = [];
    const save = vi.fn((_: NoteDraft) => new Promise<void>((done) => releases.push(done)));
    const autosave = createNoteAutosave({ delayMs: 20, retryMs: 20, save });
    autosave.change(draft("a", "two"));
    await vi.advanceTimersByTimeAsync(20);
    autosave.change(draft("a", "three"));
    releases[0]?.();
    await settle();
    expect(autosave.latest("a")?.body).toBe("three");
    expect(autosave.isSaved("a")).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(save).toHaveBeenLastCalledWith({ ...draft("a", "three"), addSources: [] });
    releases[1]?.();
    await settle();
    expect(autosave.isSaved("a")).toBe(true);
  });

  it("saves every page that was typed in, not only the last", async () => {
    const save = vi.fn(async (_: NoteDraft) => {});
    const autosave = createNoteAutosave({ delayMs: 50, save });
    autosave.change(draft("a", "alpha"));
    autosave.change(draft("b", "beta"));
    await autosave.flush();
    expect(save.mock.calls.map(([d]) => d.body)).toEqual(["alpha", "beta"]);
  });

  it("keeps text and retries after a failed save, in the page's own project", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const said: AutosaveStatus[] = [];
    const onStatus = (_: string, status: AutosaveStatus) => said.push(status);
    const autosave = createNoteAutosave({ delayMs: 10, retryMs: 15, save, onStatus });
    autosave.change(draft("a", "still here", "one"));
    await vi.advanceTimersByTimeAsync(10);
    expect(autosave.latest("a")?.body).toBe("still here");
    expect(said).toEqual(["saving", "failed"]);
    autosave.change(draft("b", "", "two"));
    await vi.advanceTimersByTimeAsync(30);
    expect(save).toHaveBeenCalledWith({ ...draft("a", "still here", "one"), addSources: [] });
    expect(autosave.isSaved("a")).toBe(true);
  });

  it("sends a new source with the text that cites it, again after a failure, then never again", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue(undefined);
    const autosave = createNoteAutosave({ delayMs: 10, retryMs: 10, save });
    autosave.change(draft("a", "x[^abc123]"), [cited]);
    await vi.advanceTimersByTimeAsync(25);
    autosave.change(draft("a", "more"));
    await autosave.flush("a");
    expect(save.mock.calls.map(([d]) => d.addSources.length)).toEqual([1, 1, 0]);
  });

  it("does not repeat what was refused, until the page or its sources change", async () => {
    const refuse = new AppError("invalid", "Too long.");
    const save = vi.fn((_: NoteDraft) => Promise.reject(refuse));
    const said: [AutosaveStatus, unknown][] = [];
    const autosave = createNoteAutosave({
      delayMs: 10,
      retryMs: 10,
      save,
      onStatus: (_, status, cause) => said.push([status, cause]),
    });
    autosave.change(draft("a", "x[^abc123]"), [cited]);
    await vi.advanceTimersByTimeAsync(100);
    await autosave.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(said).toEqual([
      ["saving", undefined],
      ["refused", refuse],
    ]);
    autosave.dropSource("a", "abc123");
    await vi.advanceTimersByTimeAsync(100);
    autosave.change(draft("a", "x"));
    await vi.advanceTimersByTimeAsync(100);
    expect(save.mock.calls.map(([d]) => d.addSources.length)).toEqual([1, 0, 0]);
  });

  it("stops saving a deleted page, and saves what was typed once it is back", async () => {
    const save = vi.fn(async (_: NoteDraft) => {});
    const autosave = createNoteAutosave({ delayMs: 10, save });
    autosave.change(draft("a", "typed"));
    autosave.hold("a");
    await vi.advanceTimersByTimeAsync(50);
    expect(save).not.toHaveBeenCalled();
    autosave.release("a");
    await vi.advanceTimersByTimeAsync(5);
    expect(save).toHaveBeenCalledOnce();
  });

  it("knows which pages are still not saved after a flush, but not deleted ones", async () => {
    const save = vi.fn(async ({ id }: NoteDraft) => {
      if (id !== "a") throw new Error("disk full");
    });
    const autosave = createNoteAutosave({ delayMs: 10, save });
    for (const id of ["a", "b", "c"]) autosave.change(draft(id, "typed"));
    expect(autosave.unsaved().map((d) => d.id)).toEqual(["a", "b", "c"]);
    await autosave.flush();
    expect(autosave.unsaved().map((d) => d.id)).toEqual(["b", "c"]);
    autosave.hold("c");
    expect(autosave.unsaved().map((d) => d.id)).toEqual(["b"]);
  });
});

import { describe, expect, it, vi } from "vitest";
import { createNoteAutosave } from "./autosave";

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("createNoteAutosave", () => {
  it("does not let a late save overwrite newer typing", async () => {
    vi.useFakeTimers();
    const releases: Array<() => void> = [];
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const autosave = createNoteAutosave({ delayMs: 20, retryMs: 20, save });
    await autosave.load({ id: "a", workspaceId: "w", title: "A", body: "one" });
    autosave.change({ body: "two" });
    vi.advanceTimersByTime(20);
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(1);
    autosave.change({ body: "three" });
    releases[0]?.();
    await flushMicrotasks();
    expect(autosave.current()?.body).toBe("three");
    vi.advanceTimersByTime(20);
    await flushMicrotasks();
    expect(save).toHaveBeenLastCalledWith({ id: "a", workspaceId: "w", title: "A", body: "three" });
    releases[1]?.();
    await flushMicrotasks();
    vi.useRealTimers();
  });

  it("saves the previous note when switching quickly", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => {});
    const autosave = createNoteAutosave({ delayMs: 50, save });
    await autosave.load({ id: "a", workspaceId: "w", title: "A", body: "alpha" });
    autosave.change({ body: "alpha edited" });
    await autosave.load({ id: "b", workspaceId: "w", title: "B", body: "beta" });
    expect(save).toHaveBeenCalledWith({
      id: "a",
      workspaceId: "w",
      title: "A",
      body: "alpha edited",
    });
    expect(autosave.current()).toEqual({ id: "b", workspaceId: "w", title: "B", body: "beta" });
    vi.useRealTimers();
  });

  it("keeps text and retries after a failed save", async () => {
    vi.useFakeTimers();
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce(undefined);
    const statuses: string[] = [];
    const autosave = createNoteAutosave({
      delayMs: 10,
      retryMs: 15,
      save,
      onStatus: (status) => statuses.push(status.kind),
    });
    await autosave.load({ id: "a", workspaceId: "w", title: "A", body: "keep me" });
    autosave.change({ body: "still here" });
    await vi.advanceTimersByTimeAsync(10);
    await flushMicrotasks();
    expect(autosave.current()?.body).toBe("still here");
    expect(statuses).toContain("error");
    await vi.advanceTimersByTimeAsync(15);
    await flushMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({
      id: "a",
      workspaceId: "w",
      title: "A",
      body: "still here",
    });
    vi.useRealTimers();
  });

  it("keeps newer text when an older search result arrives late", async () => {
    const autosave = createNoteAutosave({ save: async () => {} });
    await autosave.load({ id: "a", workspaceId: "w", title: "A", body: "old" });
    autosave.change({ body: "new" });
    await autosave.flush();
    await autosave.load({ id: "a", workspaceId: "w", title: "A", body: "old" });
    expect(autosave.current()?.body).toBe("new");
    await autosave.dispose();
  });

  it("retries a failed save in the note's own project after a switch", async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue(undefined);
    const autosave = createNoteAutosave({ delayMs: 10, retryMs: 15, save });
    await autosave.load({ id: "a", workspaceId: "one", title: "A", body: "" });
    autosave.change({ body: "text" });
    await autosave.load({ id: "b", workspaceId: "two", title: "B", body: "" });
    await vi.advanceTimersByTimeAsync(20);
    expect(save).toHaveBeenLastCalledWith({
      id: "a",
      workspaceId: "one",
      title: "A",
      body: "text",
    });
    vi.useRealTimers();
  });
});

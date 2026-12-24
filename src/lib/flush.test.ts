import { describe, expect, it, vi } from "vitest";
import { flushAll, onFlush } from "./flush";

describe("saving before close", () => {
  it("still runs the other saves when one of them fails", async () => {
    const first = vi.fn(async () => {
      throw new Error("A page could not be saved.");
    });
    const second = vi.fn(async () => {});
    const stopFirst = onFlush(first);
    const stopSecond = onFlush(second);
    await flushAll();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    stopFirst();
    stopSecond();
  });

  it("does not run a save that was taken off the list", async () => {
    const save = vi.fn(async () => {});
    const stop = onFlush(save);
    stop();
    await flushAll();
    expect(save).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import { AppError } from "../../lib/ipc";
import {
  type Buffer,
  draftsOf,
  editBuffer,
  openBuffer,
  resolveConflict,
  saveBuffer,
} from "./buffers";

const file = (text: string, hash = `h:${text}`) => ({ path: "a.ts", text, hash });
const open = (disk = "one", drafts = {}) => openBuffer("a.ts", drafts, async () => file(disk));

describe("buffers", () => {
  it("restores an unsaved draft after a restart", async () => {
    const edited = editBuffer(await open(), "mine");
    const again = await open("one", draftsOf([edited]));
    expect(again).toMatchObject({ text: "mine", state: "dirty" });
  });

  it("asks when the file changed while a draft was waiting", async () => {
    const drafts = draftsOf([editBuffer(await open(), "mine")]);
    const again = await open("theirs", drafts);
    expect(again).toMatchObject({ text: "mine", state: "conflict" });
    // The conflict must survive another restart rather than turn into a plain draft.
    expect(await open("theirs", draftsOf([again]))).toMatchObject({ state: "conflict" });
  });

  it("keeps typing that happened during a save", async () => {
    let now: Buffer | undefined = editBuffer(await open(), "two");
    const saved = await saveBuffer(
      now,
      () => now,
      async (_p, text) => {
        now = editBuffer({ ...(now as Buffer), state: "saving" }, "two and more");
        return file(text);
      },
    );
    expect(saved).toMatchObject({ text: "two and more", state: "dirty" });
    expect(saved?.base.text).toBe("two");
  });

  it("keeps the text when a save fails or the file changed outside", async () => {
    const b = editBuffer(await open(), "mine");
    const fail = (error: Error) =>
      saveBuffer(
        b,
        () => b,
        () => Promise.reject(error),
      );
    expect(await fail(new Error("Disk full"))).toMatchObject({
      text: "mine",
      state: "failed",
      message: "Disk full",
    });
    const conflict = (await fail(new AppError("changed_on_disk", ""))) as Buffer;
    expect(conflict).toMatchObject({ text: "mine", state: "conflict" });
    expect(resolveConflict(conflict, file("theirs"), "mine")).toMatchObject({
      text: "mine",
      state: "dirty",
      base: { hash: "h:theirs" },
    });
    expect(resolveConflict(conflict, file("theirs"), "disk")).toMatchObject({
      text: "theirs",
      state: "clean",
    });
  });

  it("does not reopen a file that was closed during its save", async () => {
    const b = editBuffer(await open(), "x");
    const saved = await saveBuffer(
      b,
      () => undefined,
      async (_p, t) => file(t),
    );
    expect(saved).toBeUndefined();
  });
});

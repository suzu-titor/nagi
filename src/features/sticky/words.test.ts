import { expect, it } from "vitest";
import { nameOfNote, sameText, split, textOf } from "./words";

it("names a note by its first line, and puts it together again as it was", () => {
  for (const text of ["", "one", "one\ntwo", "one\n\n  two\n", "\nno name", "  \nbody", "á\n👩‍🚀"])
    expect(sameText(textOf(split(text)), text)).toBe(true);
  expect(split("Ferry\nThe 7:40")).toEqual({ title: "Ferry", body: "The 7:40" });
  expect(split("\nThe 7:40")).toEqual({ title: "", body: "\nThe 7:40" });
});

it("does not make a name of a line that is too long for one", () => {
  const long = "a".repeat(501);
  expect(split(`${long}\nb`)).toEqual({ title: "", body: `${long}\nb` });
  expect(split("🌊".repeat(500)).title).toBe("🌊".repeat(500));
});

it("calls a note by its first words", () => {
  expect(nameOfNote({ title: "", body: "> Two dozen waves\n\nso" })).toBe("Two dozen waves");
  expect(nameOfNote({ title: "", body: " \n" })).toBe("Empty note");
});

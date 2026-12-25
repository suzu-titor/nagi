import { describe, expect, it } from "vitest";

// @ts-expect-error: the app has no Node types, and only this test reads files.
const { readFileSync, readdirSync } = await import("node:fs");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(
    (entry: { name: string; isDirectory(): boolean }) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return sources(path);
      return /\.tsx$/.test(entry.name) ? [readFileSync(path, "utf8") as string] : [];
    },
  );
}

describe("what themes change in other features' parts", () => {
  it("names only classes that something still draws", () => {
    const css = readFileSync("src/features/themes/app.css", "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const classes = new Set([...css.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1] as string));
    const code = [...sources("src/features"), ...sources("src/ui")].join("\n");
    const gone = [...classes].filter((name) => !new RegExp(`[\\s"'\`]${name}[\\s"'\`]`).test(code));
    expect(gone).toEqual([]);
  });
});

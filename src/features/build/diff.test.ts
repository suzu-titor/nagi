import { describe, expect, it } from "vitest";
import { parseDiff } from "./diff";

describe("parseDiff", () => {
  it("numbers added, removed and unchanged lines", () => {
    const [f] = parseDiff(
      "diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@ top\n one\n-two\n+2\n three\n",
    );
    expect(f).toMatchObject({ path: "a.txt", change: "modified" });
    expect(f?.hunks[0]?.heading).toBe("top");
    expect(f?.hunks[0]?.lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ["same", 1, 1],
      ["remove", 2, null],
      ["add", null, 2],
      ["same", 3, 3],
    ]);
  });

  it("is not fooled by content that looks like a header", () => {
    const files = parseDiff(
      "diff --git a/x.md b/x.md\n--- a/x.md\n+++ b/x.md\n@@ -1,2 +1,2 @@\n--- a/fake\n-diff --git a/q b/q\n+++ b/fake\n+@@ -9 +9 @@\n",
    );
    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe("x.md");
    expect(files[0]?.hunks).toHaveLength(1);
    expect(files[0]?.hunks[0]?.lines.map((l) => l.text)).toEqual([
      "-- a/fake",
      "diff --git a/q b/q",
      "++ b/fake",
      "@@ -9 +9 @@",
    ]);
  });

  it("handles new, deleted, binary and unusual names", () => {
    const files = parseDiff(
      [
        "diff --git a/new file.txt b/new file.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/new file.txt\t",
        "@@ -0,0 +1 @@",
        "+hi",
        "\\ No newline at end of file",
        "diff --git a/old.txt b/old.txt",
        "deleted file mode 100644",
        "--- a/old.txt",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-bye",
        "diff --git a/i.png b/i.png",
        "Binary files a/i.png and b/i.png differ",
        'diff --git "a/\\303\\274.txt" "b/\\303\\274.txt"',
        "new file mode 100644",
        "",
      ].join("\n"),
    );
    expect(files.map((f) => [f.path, f.change, f.binary])).toEqual([
      ["new file.txt", "added", false],
      ["old.txt", "deleted", false],
      ["i.png", "modified", true],
      ["ü.txt", "added", false],
    ]);
    expect(files[0]?.hunks[0]?.lines.at(-1)?.kind).toBe("note");
  });

  it("returns nothing for an empty diff", () => {
    expect(parseDiff("")).toEqual([]);
  });
});

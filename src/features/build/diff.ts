export interface DiffLine {
  kind: "add" | "remove" | "same" | "note";
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffFile {
  path: string;
  change: "added" | "deleted" | "modified";
  binary: boolean;
  hunks: { heading: string; lines: DiffLine[] }[];
}

/** Undoes Git's C-style quoting, which it uses for unusual file names. */
function unquote(name: string): string {
  if (!name.startsWith('"')) return name.replace(/\t$/, "");
  const bytes: number[] = [];
  const body = name.slice(1, name.lastIndexOf('"'));
  const escapes: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, "\\": 92 };
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") {
      bytes.push(...new TextEncoder().encode(body[i]));
    } else if (/^[0-7]{3}/.test(body.slice(i + 1))) {
      bytes.push(Number.parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      i += 1;
      bytes.push(escapes[body[i] ?? ""] ?? 63);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

const withoutPrefix = (name: string) => name.replace(/^[ab]\//, "");

/** Reads `git diff` output. Hunk line counts decide where content ends, so
 * file text that looks like a diff header cannot confuse the view. */
export function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let hunk: DiffFile["hunks"][number] | undefined;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split("\n")) {
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const text = line.slice(1).replace(/\r$/, "");
      if (line.startsWith("+")) {
        hunk.lines.push({ kind: "add", text, oldLine: null, newLine: newLine++ });
        newLeft--;
      } else if (line.startsWith("-")) {
        hunk.lines.push({ kind: "remove", text, oldLine: oldLine++, newLine: null });
        oldLeft--;
      } else if (line.startsWith("\\")) {
        hunk.lines.push({ kind: "note", text: line.slice(2), oldLine: null, newLine: null });
      } else {
        hunk.lines.push({ kind: "same", text, oldLine: oldLine++, newLine: newLine++ });
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (line.startsWith("diff --git ")) {
      const both = line.slice(11);
      // Without a rename both halves are equal, so the name is the second half.
      const second = both.startsWith('"')
        ? both.slice(both.indexOf('" "') + 2)
        : both.slice(Math.ceil(both.length / 2));
      file = {
        path: withoutPrefix(unquote(second.trim())),
        change: "modified",
        binary: false,
        hunks: [],
      };
      files.push(file);
      hunk = undefined;
    } else if (!file) {
    } else if (line.startsWith("new file mode")) {
      file.change = "added";
    } else if (line.startsWith("deleted file mode")) {
      file.change = "deleted";
    } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") {
      file.path = withoutPrefix(unquote(line.slice(4)));
    } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      file.binary = true;
    } else if (line.startsWith("\\") && hunk) {
      hunk.lines.push({ kind: "note", text: line.slice(2), oldLine: null, newLine: null });
    } else {
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
      if (at) {
        oldLine = Number(at[1]);
        oldLeft = Number(at[2] ?? 1);
        newLine = Number(at[3]);
        newLeft = Number(at[4] ?? 1);
        hunk = { heading: at[5] ?? "", lines: [] };
        file.hunks.push(hunk);
      }
    }
  }
  return files;
}

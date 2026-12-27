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

export interface Word {
  text: string;
  changed: boolean;
}

/** Pairs a removed line with the added line that follows, for word colouring. */
export function wordsOf(before: string, after: string): { old: Word[]; next: Word[] } {
  const a = tokens(before);
  const b = tokens(after);
  const keep = lcs(a, b);
  return { old: mark(a, keep, true), next: mark(b, keep, false) };
}

function tokens(text: string): string[] {
  return text.split(/(\s+|[^\s\w]+)/).filter((t) => t.length > 0);
}

function cell(table: number[][], i: number, j: number): number {
  return table[i]?.[j] ?? 0;
}

function lcs(a: string[], b: string[]): Set<string> {
  const rows = a.length;
  const cols = b.length;
  const table = Array.from({ length: rows + 1 }, () => Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const row = table[i];
      if (!row) continue;
      row[j] =
        a[i] === b[j]
          ? cell(table, i + 1, j + 1) + 1
          : Math.max(cell(table, i + 1, j), cell(table, i, j + 1));
    }
  }
  const kept = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (a[i] === b[j]) {
      kept.add(`${i}:${j}`);
      i++;
      j++;
    } else if (cell(table, i + 1, j) >= cell(table, i, j + 1)) i++;
    else j++;
  }
  return kept;
}

function mark(parts: string[], kept: Set<string>, left: boolean): Word[] {
  return parts.map((text, n) => {
    const hit = [...kept].some((k) => (left ? k.startsWith(`${n}:`) : k.endsWith(`:${n}`)));
    return { text, changed: !hit && text.trim().length > 0 };
  });
}

export interface TreeNode {
  name: string;
  path: string;
  folder: boolean;
  children: TreeNode[];
}

/** Files as a tree of folders. */
export function fileTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", folder: true, children: [] };
  for (const path of paths) {
    const parts = path.split("/").filter(Boolean);
    let node = root;
    parts.forEach((name, i) => {
      const here = parts.slice(0, i + 1).join("/");
      let child = node.children.find((c) => c.name === name);
      if (!child) {
        child = { name, path: here, folder: i < parts.length - 1, children: [] };
        node.children.push(child);
      }
      node = child;
    });
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    for (const n of nodes) sort(n.children);
  };
  sort(root.children);
  return root.children;
}

/** A light colouring of one line. It is not a full parser. */
export function paint(text: string): { text: string; kind: string }[] {
  const out: { text: string; kind: string }[] = [];
  const re =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\/\/.*$)|(\b(?:as|async|await|break|case|catch|class|const|continue|else|enum|export|extends|false|fn|for|from|function|if|impl|import|in|let|match|mut|new|null|pub|return|self|static|struct|super|switch|this|true|try|type|typeof|use|var|void|while)\b)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), kind: "" });
    const kind = m[1] ? "string" : m[2] ? "number" : m[3] ? "comment" : "keyword";
    out.push({ text: m[0], kind });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: "" });
  return out.length ? out : [{ text, kind: "" }];
}

export interface LineComment {
  id: string;
  path: string;
  side: "old" | "new";
  from: number;
  to: number;
  quote: string;
  text: string;
}

/** Turns comments into chips for the message box. */
export function commentsAsAttachments(comments: LineComment[]) {
  return comments.map((c) => ({
    kind: "comment" as const,
    id: c.id,
    title: `${c.path}:${c.from}${c.to !== c.from ? `-${c.to}` : ""}`,
    path: c.path,
    side: c.side,
    from: c.from,
    to: c.to,
    quote: c.quote,
    text: c.text,
  }));
}

export interface DiffFindHit {
  path: string;
  hunkIndex: number;
  lineIndex: number;
  text: string;
}

/** Case-insensitive search across all parsed diff lines (capped at 500 matches). */
export function findInDiff(files: readonly DiffFile[], query: string): DiffFindHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: DiffFindHit[] = [];
  for (const file of files) {
    for (let h = 0; h < file.hunks.length; h += 1) {
      const hunk = file.hunks[h];
      if (!hunk) continue;
      for (let l = 0; l < hunk.lines.length; l += 1) {
        const line = hunk.lines[l];
        if (!line) continue;
        if (line.text.toLowerCase().includes(q)) {
          hits.push({ path: file.path, hunkIndex: h, lineIndex: l, text: line.text });
          if (hits.length >= 500) return hits;
        }
      }
    }
  }
  return hits;
}

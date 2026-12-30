/** Made-up files, search, terminals, scripts and openers for Build frame pictures. Development only. */
import { emit } from "@tauri-apps/api/event";
import type { FoundLine, ProjectScript, TerminalInfo } from "../lib/commands/build";
import type { FileEntry } from "../lib/contracts";
import type { Handlers } from "./mock-tools";

const mockFiles = new Map<string, string>([
  [
    "package.json",
    JSON.stringify(
      {
        name: "tide-tables",
        private: true,
        scripts: { dev: "vite --port 5173", test: "vitest run" },
      },
      null,
      2,
    ),
  ],
  ["README.md", "# Tide tables\n\nHarmonic tide predictions for small harbours.\n"],
  [
    "src/tides.ts",
    `import { aliases } from "./names";

export const table: Record<string, number[]> = {
  "st-marys": [0.4, 2.8, 5.1, 2.6, 0.5],
  "newlyn": [0.3, 2.5, 4.9, 2.3, 0.4],
};

export function harbour(name: string) {
  const key = name.trim().toLowerCase();
  const found = table[key];
  return found ?? table[aliases[key] ?? ""] ?? null;
}
`,
  ],
  [
    "src/names.ts",
    `export const aliases: Record<string, string> = {
  "st marys": "st-marys",
  "st mary's": "st-marys",
};
`,
  ],
  [
    "src/charts/line.ts",
    `export function scalePoint(value: number, max: number, height: number): number {
  if (max <= 0) return height;
  return Math.round(height - (value / max) * height);
}
`,
  ],
  ["docs/harbours.md", "# Harbour list\n\n- St Mary's (Scilly)\n- Newlyn\n- Falmouth\n"],
  ["docs/tide-chart.png", "__MOCK_IMAGE__"],
]);

const SAMPLE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAH0lEQVR42mNgYGBg+M+ABzAxYAVMDAwMDDiUwBTgAwAnwAP9fQ8l2QAAAABJRU5ErkJggg==";

let mockScripts: ProjectScript[] = [
  {
    id: "script-dev",
    name: "Dev server",
    command: "pnpm dev",
    onWorktree: false,
    url: "http://localhost:5173/",
    shared: false,
  },
  {
    id: "shared:0",
    name: "Run tests",
    command: "pnpm test",
    onWorktree: false,
    url: null,
    shared: true,
  },
];

interface MockTerm {
  id: string;
  workspaceId: string;
  threadId: string | null;
  title: string;
  cwd: string;
  text: string;
  at: number;
  servers: string[];
}

const mockTerms = new Map<string, MockTerm>();
let termSeq = 1;

function listFolder(prefix: string): FileEntry[] {
  const clean = prefix.replace(/^\/+|\/+$/g, "");
  const dirs = new Set<string>();
  const files: FileEntry[] = [];
  for (const [path, text] of mockFiles) {
    if (clean && !path.startsWith(`${clean}/`)) continue;
    const rest = clean ? path.slice(clean.length + 1) : path;
    const slash = rest.indexOf("/");
    if (slash >= 0) {
      dirs.add(rest.slice(0, slash));
    } else if (rest) {
      files.push({ name: rest, path, kind: "file", size: text.length });
    }
  }
  const dirEntries: FileEntry[] = [...dirs].sort().map((name) => ({
    name,
    path: clean ? `${clean}/${name}` : name,
    kind: "directory",
    size: 0,
  }));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return [...dirEntries, ...files];
}

export const buildP4Handlers: Handlers = {
  file_list: ({ path }) => listFolder(path),
  file_read: ({ path }) => {
    const text = mockFiles.get(path);
    if (text === undefined) throw { code: "not_found", message: "That file no longer exists." };
    return { path, text, hash: `mock-${text.length}` };
  },
  file_read_image: ({ path }) => {
    if (!mockFiles.has(path)) throw { code: "not_found", message: "That file no longer exists." };
    return { path, dataUrl: SAMPLE_PNG, bytes: 98 };
  },
  file_write: ({ path, text }) => {
    mockFiles.set(path, text);
    return { path, text, hash: `mock-${text.length}` };
  },
  file_create: ({ path, folder }) => {
    if (folder) {
      mockFiles.set(`${path}/.keep`, "");
    } else {
      mockFiles.set(path, "");
    }
    return null;
  },
  file_rename: ({ path, to }) => {
    const text = mockFiles.get(path);
    if (text !== undefined) {
      mockFiles.delete(path);
      mockFiles.set(to, text);
    }
    return null;
  },
  file_delete: ({ path }) => {
    mockFiles.delete(path);
    for (const k of [...mockFiles.keys()]) {
      if (k.startsWith(`${path}/`)) mockFiles.delete(k);
    }
    return null;
  },
  files_find: ({ query }) => {
    const q = query.trim().toLowerCase();
    const all = [...mockFiles.keys()].filter((p) => !p.endsWith("/.keep"));
    if (!q) return all;
    return all.filter((p) => p.toLowerCase().includes(q));
  },
  files_search: ({ query }) => {
    const q = query.trim().toLowerCase();
    if (!q) return { lines: [], cut: false };
    const lines: FoundLine[] = [];
    for (const [path, content] of mockFiles) {
      content.split("\n").forEach((line, idx) => {
        if (line.toLowerCase().includes(q)) {
          lines.push({ path, line: idx + 1, text: line.trim() });
        }
      });
    }
    return { lines: lines.slice(0, 200), cut: lines.length > 200 };
  },
  script_list: () => mockScripts,
  script_save: ({ scripts }) => {
    mockScripts = scripts.map((s, i) => ({ ...s, id: s.id || `script-${i + 1}` }));
    return mockScripts;
  },
  work_apps: () => [
    { id: "vscode", name: "VS Code" },
    { id: "explorer", name: "File Explorer" },
    { id: "wt", name: "Windows Terminal" },
    { id: "powershell", name: "PowerShell" },
  ],
  work_open_in: () => null,
  terminal_list: ({ workspaceId }) =>
    [...mockTerms.values()]
      .filter((t) => t.workspaceId === workspaceId)
      .map<TerminalInfo>((t) => ({
        id: t.id,
        title: t.title,
        cwd: t.cwd,
        running: true,
        servers: t.servers,
      })),
  terminal_open: ({ workspaceId, threadId, id, fresh, title, command }) => {
    if (id) {
      const existing = mockTerms.get(id);
      if (existing) {
        return {
          id: existing.id,
          text: existing.text,
          at: existing.at,
          title: existing.title,
          cwd: existing.cwd,
          servers: existing.servers,
        };
      }
    }
    if (!fresh && !command) {
      const existing = [...mockTerms.values()].find((t) => t.workspaceId === workspaceId);
      if (existing) {
        return {
          id: existing.id,
          text: existing.text,
          at: existing.at,
          title: existing.title,
          cwd: existing.cwd,
          servers: existing.servers,
        };
      }
    }
    const newId = `mock-term-${termSeq++}`;
    const prompt = "PS C:\\Projects\\tide-tables> ";
    const text = command
      ? `${prompt}${command}\r\n  VITE v6.2.0  ready in 140 ms\r\n  ➜  Local:   http://localhost:5173/\r\n`
      : prompt;
    const servers = command?.includes("dev") ? ["http://localhost:5173/"] : [];
    const term: MockTerm = {
      id: newId,
      workspaceId,
      threadId: threadId ?? null,
      title: title || `Terminal ${mockTerms.size + 1}`,
      cwd: "C:\\Projects\\tide-tables",
      text,
      at: text.length,
      servers,
    };
    mockTerms.set(newId, term);
    if (servers.length > 0) {
      setTimeout(() => {
        void emit("terminal:server", {
          id: newId,
          workspaceId,
          threadId: threadId ?? null,
          url: servers[0],
        });
      }, 60);
    }
    return {
      id: term.id,
      text: term.text,
      at: term.at,
      title: term.title,
      cwd: term.cwd,
      servers: term.servers,
    };
  },
  terminal_write: ({ id, data }) => {
    const term = mockTerms.get(id);
    if (!term) return null;
    const out = data === "\r" ? "\r\nPS C:\\Projects\\tide-tables> " : data;
    term.text += out;
    term.at += out.length;
    void emit("terminal:data", { id, data: out, at: term.at });
    return null;
  },
  terminal_resize: () => null,
  terminal_close: ({ id }) => {
    mockTerms.delete(id);
    void emit("terminal:exit", { id, code: 0 });
    return null;
  },
};

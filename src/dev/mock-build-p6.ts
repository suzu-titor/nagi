/** Made-up Git and diffs for Build pictures. Development only. */
import type {
  Branch,
  Commit,
  DiffSource,
  PullRequest,
  WorkState,
  Worktree,
} from "../lib/commands/build";
import type { Handlers } from "./mock-tools";

const DIFF = `diff --git a/src/tides.ts b/src/tides.ts
index 1111111..2222222 100644
--- a/src/tides.ts
+++ b/src/tides.ts
@@ -1,4 +1,5 @@ export function harbour(name: string) {
 export function harbour(name: string) {
   const key = name.trim().toLowerCase();
-  return table[key] ?? null;
+  const found = table[key];
+  return found ?? table[aliases[key] ?? ""] ?? null;
 }
diff --git a/src/names.ts b/src/names.ts
new file mode 100644
--- /dev/null
+++ b/src/names.ts
@@ -0,0 +1,4 @@
+export const aliases: Record<string, string> = {
+  "st marys": "st-marys",
+  "st mary's": "st-marys",
+};
`;

const state = (): WorkState => ({
  path: "C:\\Projects\\tide-tables",
  branch: "nagi/harbour-names",
  base: "main",
  added: 6,
  removed: 1,
  files: 2,
  ahead: 1,
  behind: 0,
  remote: "origin/nagi/harbour-names",
  pullRequest: {
    number: 18,
    title: "Harbour names",
    url: "https://github.com/example/tide-tables/pull/18",
    state: "open",
    checks: { passed: 3, failed: 0, running: 1 },
  } satisfies PullRequest,
  pullRequestsReason: null,
});

const branches: Branch[] = [
  {
    name: "main",
    current: false,
    remote: false,
    usedIn: "C:\\Projects\\tide-tables",
    at: Date.now(),
  },
  { name: "nagi/harbour-names", current: true, remote: false, usedIn: null, at: Date.now() },
  { name: "origin/main", current: false, remote: true, usedIn: null, at: Date.now() },
];

const commits: Commit[] = [
  {
    hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    subject: "Look up harbour aliases",
    author: "Nagi",
    at: Date.now(),
  },
  {
    hash: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    subject: "First tide table",
    author: "Nagi",
    at: Date.now() - 86400000,
  },
];

let worktrees: Worktree[] = [
  {
    path: "C:\\Projects\\tide-tables-worktrees\\nagi-harbour-names",
    branch: "nagi/harbour-names",
    threads: [{ id: "mock-thread", title: "Harbour names" }],
    unsaved: true,
    bytes: 12000,
  },
];

export const buildP6Handlers: Handlers = {
  git_status: () => ({
    repository: true,
    branch: "nagi/harbour-names",
    files: [
      { path: "src/tides.ts", status: " M" },
      { path: "src/names.ts", status: "??" },
    ],
  }),
  git_diff: ({ path }) => {
    const [tracked, added] = DIFF.split("diff --git a/src/names.ts");
    if (!path) return tracked ?? DIFF;
    if (path.includes("names")) return `diff --git a/src/names.ts${added ?? ""}`;
    return tracked ?? DIFF;
  },
  work_state: () => state(),
  work_diff: ({ source }: { threadId: string; source: DiffSource; ignoreSpace: boolean }) => ({
    files: [
      { path: "src/tides.ts", added: 2, removed: 1 },
      { path: "src/names.ts", added: 4, removed: 0 },
    ],
    diff: source.kind === "commit" ? (DIFF.split("diff --git a/src/names.ts")[0] ?? DIFF) : DIFF,
    cut: false,
  }),
  git_branches: () => branches,
  git_switch: () => null,
  git_log: () => commits,
  git_write_message: () => "Look up harbour aliases\n\n6 lines added, 1 removed.",
  git_commit: ({ message }) => ({
    hash: "cccccccccccccccccccccccccccccccccccccccc",
    said: `Committed. ${message}`,
  }),
  git_push: () => "Pushed nagi/harbour-names to origin.",
  git_pull: () => "Already up to date.",
  git_create_pull_request: ({ title }) => ({
    number: 19,
    title,
    url: "https://github.com/example/tide-tables/pull/19",
    state: "open",
    checks: { passed: 0, failed: 0, running: 2 },
  }),
  worktree_list: () => worktrees,
  worktree_remove: ({ path }) => {
    const found = worktrees.find((w) => w.path === path);
    if (found?.unsaved)
      throw { code: "invalid", message: "This worktree has changes that are not committed." };
    worktrees = worktrees.filter((w) => w.path !== path);
    return null;
  },
};

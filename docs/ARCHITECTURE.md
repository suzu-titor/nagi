# Architecture

Nagi is a Tauri 2 app. A Rust core owns everything privileged. One trusted
webview, labelled `ui`, draws the interface. Each web page runs in its own
native WebView2 surface, positioned beside the interface by the core.

## Trust boundaries

- Only the `ui` webview can call native commands. Tauri capabilities name that
  webview alone, and `guarded` in `src-tauri/src/lib.rs` refuses other callers.
- Pages never push data into Nagi. When you keep a passage, the core reads the
  selection from the page, checks its size and origin, and cleans its address.
- Web pages, previews, Markdown and agent output are untrusted input.
- File access is resolved and checked against the project folder, including
  symlinks and junctions. Running project code needs explicit trust.

## Areas

Each area has one owner at a time. Shared files change through integration.

| Area                            | Interface                                    | Native core                                         |
| ------------------------------- | -------------------------------------------- | --------------------------------------------------- |
| Shell, greeting, new tab, brand | `src/features/shell`, `src/styles`, `assets` | none                                                |
| Browser and storage             | `src/features/browser`                       | `browser*`, `store/`, `workspace.rs`, `migrations/` |
| Notebook and context            | `src/features/notebook`                      | `notes*`                                            |
| Build tools and agent           | `src/features/build`                         | `files`, `git`, `terminal`, `preview`, `agent`      |
| Integration                     | `src/lib`, `src/App.tsx`, manifests, CI      | `lib.rs`, `error.rs`                                |

`src/lib/contracts.ts` lists every command and event that crosses the boundary.

## How a request to an agent runs

1. The interface asks the core to compose the request: your message, plus the
   items listed above it. "Show exactly what will be sent" shows that same text.
2. The core makes a Git worktree outside the project and starts your own
   installed agent there. It holds the last commit, your uncommitted edits and
   new files, except those that look like secrets.
3. When the agent wants to do something it has not been allowed to do, it asks
   through a small local bridge and waits for your answer. No answer means no.
4. The result is a diff. Adding it applies the diff to your project; discarding
   it removes the copy.

Agents and previews belong to a Windows job object, so they end with Nagi even
if it crashes. Nothing is run again on restart: an interrupted run is marked and
its copy kept for you to review.

## Tabs that sleep

A hidden tab is suspended after the time set in Settings, 30 minutes by default.
At twice that time its page is closed to free memory, and loads again at the
same scroll position when you return. A page playing media is not suspended. A page
with typed text, embedded frames, back and forward history or a project preview
is suspended but never closed.

## Storage

Projects, tabs, notes and conversations live in one SQLite database in your
Windows profile. Writes made while you browse go through a background queue, so
the interface does not wait for the disk. A damaged database is set aside, never
deleted, and Nagi starts with a new one.

Set `NAGI_DATA_DIR` to run against a different folder. Tests and
`scripts/measure.ps1` always do.

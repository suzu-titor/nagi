# Architecture

Nagi is a Tauri 2 app. A Rust core owns everything privileged. One trusted
webview, labelled `ui`, draws the interface. Each web page runs in its own
native WebView2 surface, positioned beside the interface by the core.

## Trust boundaries

- Only the `ui` webview can call native commands. Tauri capabilities name that
  webview alone, and `guarded` in `src-tauri/src/lib.rs` refuses other callers.
- Pages never push data into Nagi. The core reads a page or a selection when you
  ask, checks it, and cleans its address.
- Web pages, previews, Markdown and agent output are untrusted input.
- File access is resolved and checked against the project folder, including
  symlinks and junctions. Running project code needs explicit trust.

## Areas

Each area has one owner at a time. Shared files change through integration.

| Area                            | Interface                                              | Native core                                         |
| ------------------------------- | ------------------------------------------------------ | --------------------------------------------------- |
| Shell, greeting, new tab, brand | `src/features/shell`, `src/styles`, `src/ui`, `assets` | none                                                |
| Browser and storage             | `src/features/browser`                                 | `browser*`, `store/`, `workspace.rs`, `migrations/` |
| Conversation                    | `src/features/conversation`, `src/features/markdown`   | `agent/`                                            |
| Notebook                        | `src/features/notebook`                                | `notes/`                                            |
| Build tools                     | `src/features/build`                                   | `files`, `git`, `terminal`, `preview`, `job.rs`     |
| Integration                     | `src/lib`, `src/App.tsx`, manifests, CI                | `lib.rs`, `error.rs`, `main.rs`                     |

`src/lib/contracts.ts` lists every command and event that crosses the boundary.
Interface colour, typography, corner radii and motion come from
`src/styles/tokens.css`, `src/styles/base.css` and `src/styles/motion.css`.

## One conversation, three places

A conversation (a thread) belongs to a project and is the same one beside a web
page, in the notebook and in Build. It is a list of runs. A run is one message
and its reply, in one of two modes:

- **Ask** (Claude Code only) answers from what you attach. The provider gets no
  tools at all: it cannot read files, run commands or open pages, and Nagi stops
  it unless it confirms that at startup.
- **Build** changes a separate copy of the project.

Every run starts a fresh provider process. The interface builds the whole
message: your text, what you attached, and the earlier messages that go along.
"Show exactly what will be sent" shows that same text, and any part can be taken
off. A provider that has not seen the earlier part gets it only after you agree.
The core stores what was sent with the run and never runs it again.

Unsent text is a draft, saved per conversation. Conversations held without a
project are temporary and end with Nagi, unless you move them into a project.

## Reading a page

A page is read when a question is about it, or with every question if you chose
that for all sites or for one. The interface decides this from the words of the
message alone (`conversation/about.ts`); no model is asked. The line above the
message box shows the page before anything is sent, and Send reads it once more, so
a page that changed or a tab that moved on is never sent as it was. If the page
cannot be read, nothing is sent and the line says why.

The core runs one script in a world of its own inside the tab, separate from the page's scripts, and uses the browser's
own getters, because a page can name a field after a built-in property. It
returns the text as numbered blocks (`p1`, `p2`, ...), and leaves out form
fields, frames, scripts and most hidden text. The core checks the reply again,
removes invisible characters, limits its size, and refuses it if the tab moved
on meanwhile. A page that is still filling in gets a few seconds to finish.

A PDF is taken from the tab and parsed by a second copy of Nagi without a window
(`nagi --read-pdf`), with limits on time and memory. Its pages become headings. A
scan has no text to read, and Nagi says so. A video gives its title, channel,
description, and the transcript only while the page itself shows it.

A page can still hide words in ways the script does not notice, such as a mask, a
cover or a closed shadow tree. "Show exactly what will be sent" shows them.

Each source in a conversation has a label, so a reply can cite `[S1.p4]`. The
interface turns that into a numbered marker only if the passage was really sent.
Following a marker finds the text in the open page, or shows the saved passage
when the page has changed. In a notebook the marker becomes `[^id]`, and the
passage, its address and the date are kept with the page.

## Building

1. The core makes a Git worktree outside the project and starts your own
   installed agent there. It holds the last commit, your uncommitted edits and
   new files, except those that look like secrets.
2. When Claude Code wants to do something it has not been allowed to do, it asks
   through a small local bridge and waits for your answer. No answer means no.
   Codex builds run under Codex's own workspace-write sandbox and do not use
   that bridge.
3. The result is a diff. You can preview the copy, add all or some of its files,
   or discard it. Adding checks first whether each file still fits. It never
   touches your index or stashes.

A build can hand work to **helpers** through the same bridge (`delegate`,
`wait_for_helpers`, `read_helper`, `take_changes`). A helper is an ordinary run
in its own copy, with its own permission questions, shown under the message that
started it. Helpers cannot have helpers. Two builds, two helpers and three
questions can run at once; the rest wait in line.

Every change to a run is one numbered event. The core changes the saved run and
hands out the event under one lock, so the interface can tell which events a
freshly loaded run already contains.

Agents and previews belong to a Windows job object, so they end with Nagi even
if it crashes. Nothing is run again on restart: an interrupted run is marked and
its copy kept for you to review.

## Tabs that sleep

A hidden tab is suspended after the time set in Settings, 30 minutes by default.
At twice that time its page is closed to free memory, and loads again at the
same scroll position when you return. A page playing media is not suspended. A page
with typed text, embedded frames, back and forward history or a project preview
is suspended but never closed.

## Notebooks

Each project has its own notebooks, shown as a library of covers or as a list,
and each notebook holds ordered Markdown pages. Every query is scoped to its
project. Keeping a passage from a web page or choosing **Save to notebook** on a
reply creates or appends to a page and stores its cited sources as `[^id]`
records alongside the text.

## Storage

Projects, tabs, notebooks and conversations live in one SQLite database in your
Windows profile (schema version 6, append-only migrations `0001` through `0006`
in `src-tauri/migrations/`). Writes made while you browse go through a
background queue, so the interface does not wait for the disk. A damaged
database is set aside, never deleted, and Nagi starts with a new one.

Set `NAGI_DATA_DIR` to run against a different folder. Tests and
`scripts/measure.ps1` always do.

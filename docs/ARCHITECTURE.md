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

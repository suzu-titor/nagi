# nagi

A quiet, local-first desktop browser and workspace for Windows 11. Opening a
project brings back its browser tabs, notes, research, code, agent conversations
and live preview in one window.

![Nagi start screen with a living night sky](docs/screenshots/start-sky.png)

## What is inside

- **Browse:** Native WebView2 tabs on the left, right or top, an independent
  side rail for web apps, split view, per-site zoom, find in page, unified
  menus, and a built-in ad and tracker blocker.
- **Research:** Start from a question with open tabs, local files or notebooks,
  highlight passages with citations, and keep recent notebooks with live page
  previews on the Research home.
- **Build:** Run Claude Code or Grok against an isolated Git worktree copy of
  your project with explicit permission prompts, diff review, partial accept,
  terminal, editor and live preview.
- **Separate histories by mode:** Browse, Research and Build each keep their
  own conversation history, last active thread, drafts and provider settings,
  with explicit actions to continue, copy, move or promote between modes.
- **Calm, adaptable shell:** Neutral light, dark and custom themes, a living
  start-screen sky that follows time of day and chosen-place weather, and a
  limited-time seasonal holiday theme.

### Browse and Ask

![Nagi Browse workspace with an article and Ask Nagi side panel](docs/screenshots/browse.png)

### Research

![Nagi Research home with prompt composer and Recent notebooks](docs/screenshots/research.png)

### Build

![Nagi Build workspace](docs/screenshots/build.png)

## Run it

You need Node 24, pnpm 10, Rust 1.92 or newer, and the Visual Studio C++ build
tools. Windows 11 includes the WebView2 runtime.

```
pnpm install
pnpm dev
```

`pnpm build` makes the app at `src-tauri/target/release/nagi.exe` and an
installer in `src-tauri/target/release/bundle/nsis`. The installer is not signed,
so Windows warns before it runs.

See [the architecture notes](docs/ARCHITECTURE.md) for how it fits together, and
[the security notes](docs/SECURITY.md) for what is and is not protected.

## Try it with a sample

With Git installed, choose **Try a sample project** on the first screen. It is a
tide timetable for an invented harbour, with one small feature left to add. The
sample is created trusted so its preview can start; folders you open yourself
stay untrusted until you allow them.

1. Switch to **Build**, open **Preview**, leave the preview command empty and
   choose **Start preview**.
2. Follow **Read the harbour guide** at the foot of the page. Press **Ctrl+K**,
   choose **Summarize this page**, check what will be sent, and choose **Send**.
   This needs Claude Code or Grok installed and signed in.
3. Choose **Save to notebook** under the reply to keep it with its sources. Then
   choose **Build from this**, ask for the sill crossing times to be added, and
   choose **Send**.
4. Answer any permission requests, read the proposed changes, and add them to
   your project. The preview reloads with the result.

To make a copy in a folder of your own, run
`node scripts/sample.mjs <new folder>` and open it with **Open folder**.

## Speed and memory

Two runs of one release build, measured on 25 December 2026 with
`scripts/measure.ps1 -Long` on an Intel i7-13620H with 16 GB of memory, Windows
11 and WebView2 159, with light use of the machine by other programs.

| What                                                      | Result (two runs)      |
| --------------------------------------------------------- | ---------------------- |
| First start, new data folder (median of 5, range 299–516) | 312 ms / 314 ms        |
| Later starts (median of 5, range 274–365)                 | 282 ms / 313 ms        |
| Processor use at rest, 10 tabs (15 seconds)               | 0.18% / 0.23% of total |
| Memory, 1 tab                                             | 246 MB / 244 MB        |
| Memory, 10 tabs                                           | 505 MB / 511 MB        |
| Memory, 10 tabs, once the 9 hidden ones had been released | 338 MB / 324 MB        |

Memory is the private working set of Nagi and every WebView2 process it starts.
The tabs were small local test pages, so real sites will use more. The sleep
delay was shortened for the test. Windows had already read the app from disk, so
the first start after a reboot will be slower.

## Known limits

- Windows 11 only.
- An agent's copy leaves out ignored files (including installed dependencies),
  submodule contents, and new files that are locked, over 5 MB or look like
  secrets, such as `.env` or `credentials.json`.
- Asking questions needs Claude Code or Grok, and leading helpers needs Claude
  Code. Codex can only run builds. It runs commands in a sandbox of its own
  without asking you first, and has not been tested against the real service.
  Kimi Code cannot be used yet.
- Apps in the side rail are ordinary websites. One that needs something WebView2
  lacks, such as a sign-in that refuses embedded browsers, will not work.
- A conversation holds up to 200 messages. After that you start a new one.
- A sleeping tab with back and forward history, typed text or embedded frames
  keeps its memory.
- Preview addresses change between runs, so a note kept from a preview cannot
  reopen its source after a restart.
- Notes, conversations and sessions are stored unencrypted in your Windows
  profile.
- There is no automatic update.

## Licences

Nagi is open source under the [MIT licence](LICENSE). Other people's work that ships
in the app keeps its own licence and is listed in [the third-party notices](THIRD_PARTY_NOTICES.md).

# nagi

A calm browser for Windows 11 that keeps your work together. Open a project and
its tabs, notes, research, code and conversations are back where you left them,
in one quiet window.

![The start screen at night, with a full moon over a bank of clouds](docs/screenshots/start-sky.png)

The sky on the start screen is the sky outside: it turns to dusk and night with
your clock, and if you choose a place it rains and snows when it does there.

## Browse

![An article with a question about it beside the page, answered with numbered sources](docs/screenshots/browse.png)

- **Ask about the page.** The answer cites the passages it used, and a click takes
  you to them. You see what will be sent before it goes, and you can take it off.
- **Ads and trackers are blocked** from the first start, in Nagi itself and not in
  an extension. Turn it off for a site from the shield in the address field.
- **Your layout.** Tabs left, right or on top, apps in a rail on either side, two
  pages side by side, and themes you can make and share as plain files.
- Find on a page, a zoom for each site, downloads, history, and a new tab page of
  your own.

## Research

![The home of Research, with a question field and three notebooks lying open beside their covers](docs/screenshots/research.png)

Start from a question. Collect pages, PDFs and files, highlight what matters, ask
across all of it, and keep the answers in notebooks with their sources.

## Build

![A finished change waiting to be added to the project, with its lines shown](docs/screenshots/build.png)

Hand a task to Claude Code or Grok. It works in a copy of your project, asks before
it runs commands, and nothing reaches your files until you add it. Files, an editor,
a terminal, changes and a live preview are in the same window.

Browse, Research and Build each keep their own conversations. Moving one to another
place is always your choice, and looking at one never lets it change code.

## What stays on your computer

Everything Nagi keeps is in your Windows profile. It has no account, no server
and no telemetry of its own. A page is only sent to an assistant when your question is about it, or
when you choose to send pages with every question, and it goes through the assistant
you already use. Nagi itself asks only for two things: filter lists for the ad blocker,
and the weather if you chose a place. Suggestions as you type come from your own history.
[The security notes](docs/SECURITY.md) say what is and is not protected.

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

[The architecture notes](docs/ARCHITECTURE.md) say how it fits together, and
[CONTRIBUTING.md](CONTRIBUTING.md) how to work on it.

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
- The ad blocker hides and blocks by public lists. A site that sends its ads from its
  own address can still show some.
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

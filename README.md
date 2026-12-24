# nagi

A quiet, local-first desktop workspace for people who build things. Opening a
project brings back its browser tabs, notes, code, agent conversations and
preview in one place.

Early development. Windows 11 first.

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
tide timetable for an invented harbour, with one small feature left to add.

1. Switch to **Build** and set the main view to **Preview**. Leave the preview
   command empty and choose **Start preview**.
2. Follow **Read the harbour guide** at the foot of the page. Highlight the
   section under "Crossing the sill", right-click and choose **Keep in
   Notebook**.
3. Open **Notebook** and drag the note to the drop area that appears. Ask for the
   sill crossing times to be added, then choose **Send**. This needs Claude Code
   or Codex installed and signed in.
4. Read the proposed changes and add them. The preview reloads with the result.

To make a copy in a folder of your own, run
`node scripts/sample.mjs <new folder>` and open it with **Open folder**.

## Speed and memory

One release build, measured on 24 December 2026 with `scripts/measure.ps1` on an
Intel i7-13620H with 16 GB of memory, Windows 11 and WebView2 159, while the
machine was in light use.

| What                                                      | Result         |
| --------------------------------------------------------- | -------------- |
| First start, new data folder (median of 5)                | 332 ms         |
| Later starts (median of 5)                                | 299 ms         |
| Processor use at rest, 10 tabs (5 seconds)                | 0.33% of total |
| Memory, 1 tab                                             | 241 MB         |
| Memory, 10 tabs                                           | 499 MB         |
| Memory, 10 tabs, once the 9 hidden ones had been released | 328 MB         |

Memory is the private working set of Nagi and every WebView2 process it starts.
The tabs were small local test pages, so real sites will use more. The sleep
delay was shortened for the test. Windows had already read the app from disk, so
the first start after a reboot will be slower.

## Known limits

- Windows 11 only.
- An agent's copy leaves out ignored files (including installed dependencies),
  submodule contents, and new files that are locked, over 5 MB or look like
  secrets, such as `.env` or `credentials.json`.
- Claude Code is tested with a real account. Codex support has not been tested
  against the real service.
- A sleeping tab with back and forward history, typed text or embedded frames
  keeps its memory.
- Preview addresses change between runs, so a note kept from a preview cannot
  reopen its source after a restart.
- Notes and sessions are stored unencrypted in your Windows profile.
- There is no automatic update.

## Licences

Nagi's own licence has not been decided yet. Other people's work that ships in
the app is listed in [the third-party notices](THIRD_PARTY_NOTICES.md).

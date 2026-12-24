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

See [the architecture notes](docs/ARCHITECTURE.md) for how it fits together.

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

## Licences

Nagi's own licence has not been decided yet. Other people's work that ships in
the app is listed in [the third-party notices](THIRD_PARTY_NOTICES.md).

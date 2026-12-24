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

With Git installed, make a disposable project: a tide timetable for an invented
harbour, with one small feature left to add. The folder must be new or empty.

```
node scripts/sample.mjs ../wrenmouth
```

1. In Nagi, choose **Open folder** and pick the new folder.
2. Switch to **Build** and set the main view to **Preview**. Choose **Review and
   trust…**, leave the preview command empty and choose **Start preview**.
3. Follow **Read the harbour guide** at the foot of the page. Highlight the
   section under "Crossing the sill", right-click and choose **Keep in
   Notebook**.
4. In **Assistant**, attach that note and ask for the sill crossing times to be
   added. This needs Claude Code or Codex installed and signed in. **Review**
   shows what changed.

Delete the folder when you are done.

## Licences

Nagi's own licence has not been decided yet. Other people's work that ships in
the app is listed in [the third-party notices](THIRD_PARTY_NOTICES.md).

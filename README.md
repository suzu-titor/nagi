<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.webp"><img src="docs/readme/banner-light.webp" alt="Nagi. Not just a browser" width="100%"></picture>
</p>

<p align="center">
  A browser for Windows 11 that keeps your work together. Open a project, and its tabs,
  notes, research, code and conversations are back where you left them.
</p>

<p align="center">
  <a href="https://github.com/suzu-titor/nagi/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/download-dark.png"><img src="docs/readme/download-light.png" alt="Download for Windows" height="44"></picture></a>
  &nbsp;
  <a href="#build-it-yourself"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/source-dark.png"><img src="docs/readme/source-light.png" alt="Build it yourself" height="44"></picture></a>
  &nbsp;
  <a href="docs/ARCHITECTURE.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/how-dark.png"><img src="docs/readme/how-light.png" alt="How it works" height="44"></picture></a>
</p>

<p align="center">
  <a href="https://suzu-titor.github.io/nagi/">Visit the website</a>
  &nbsp;&nbsp;
  <a href="https://youtu.be/R2YIv8wAjDU">Watch the trailer</a>
  &nbsp;&nbsp;
  <a href="docs/GUIDE.md">A short guide</a>
</p>

<br>

**Nagi is in beta, and looking for people to try it.** Use it for ten minutes, then
[say where you got stuck](https://github.com/suzu-titor/nagi/issues/new?template=1-first-impression.yml).
You do not need an assistant or an account to browse with it.

## Begin with what you are here for

The start screen opens on **modes**. **Internet** is for just browsing, **Study** and **Work** are
there from the first day, and you make the others, each with a name, an icon and a colour. A mode
keeps its own tabs, notes and conversations, and holds the projects you put in it.

They stand at the top of the sidebar, one press or one key apart, and each comes back as you left
it. What an agent was doing goes on while you are in another one. The corner of the window says who
is at work and who needs you, lets you answer there, and leads to the work and back.

Your projects lie below as containers that fold, each with its tabs. Drag a tab from one to
another. A project that is folded takes no memory for its pages.

## Browse

![Modes and projects in the sidebar, an article in the middle, and a question about it beside the page, answered with numbered sources](docs/readme/browse.webp)

- **Ask about the page.** Just ask: when your question is about the page beside it, the page
  goes along by itself, and the line above the message says so. The answer cites the passages
  it used, and a click takes you to them. Ask for research and read the answer right there
  with its sources, then say "build me..." so what you read, asked and found goes along. You
  see what will be sent before it goes, and you can take parts off.
- **A player in the sidebar, and site tiles.** What plays in a tab you are not looking at
  appears in a player in the sidebar: pause, skip, seek, change the volume, or let a video
  float over everything. Right-click any tab and choose **Pin tab** to keep it as a tile at
  the top of the sidebar.
- **Dictation stays on this PC.** A microphone button in the message box writes what you
  say. Speech is recognised here, nothing is saved as a recording, and nothing is sent
  until you send the message.
- **Mist stops ads and trackers** from the first start. It is part of Nagi and not an
  extension. Its shield in the address field shows who was stopped on the page and in the
  last thirty days, and turns it off for a site.
- **Dangerous sites can get a warning.** Microsoft SmartScreen checks each address for that,
  so it is off until you turn it on in **Settings**, **Privacy and security**.
- **Your password manager has a button in the bar.** One press opens 1Password, Bitwarden or
  Proton Pass in a sheet below it, and another closes it.
- **Google Calendar on the new tab page.** Connect it once, and the month shows what is on each
  day. Nagi reads the calendar and never changes it.
- **Tabs in groups, each with its own volume.** Give a group a name and a colour, fold it away,
  and right-click any tab to turn it down or mute it.
- **Pull anything into its own window.** Drag a tab out, or hold Browse, Research or Build and
  take the button to another screen. It opens up into a window, and what is running goes on.
  Drop it back to put it away.
- **Your layout.** Tabs left, right or on top, apps in a rail on either side, two pages side
  by side, and themes you can make and share as plain files.

## Research

![The Bag in Research, showing a project's notebooks with their covers and page previews](docs/readme/research.webp)

Start from a question, or say "research..." while you browse. Nagi searches the web, reads
what it finds, and writes its own answer with the passage behind every fact.

Every project has one **Bag** for its notebooks. Collect pages, PDFs and files, highlight what
matters, ask across all of it, and keep the answers in notebooks with their sources. Pin,
reorder, search, archive, copy or move notebooks across projects and modes, or drag a
notebook, page or source straight into a conversation.

## Build

![The new Build with a finished turn, Open page, and file changes beside the conversation](docs/readme/build.webp)

Build is based on open source [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc.
(MIT), built into Nagi so its conversations belong to your projects. Nagi is unofficial and
not affiliated with or endorsed by them.

Hand a task to Claude Code, Codex, Grok, Gemini or Kimi Code and watch every step. Folders with or
without Git work, with nothing to set up and no first commit to make. After a turn, see what
changed, keep it, or undo only its files while keeping your conversation and any lines you
changed since. **Open page** shows what a build made in a tab that keeps its address after a
restart and follows later changes. Terminals, diffs, Git, tool servers, skills and scheduled
builds stand beside the conversation.

When a build needs permission or asks a question while you browse, the request comes to you in
the corner of the window with a short sound. Allow it, refuse it, or tell it what to do
instead without leaving the page. A build that wants to search the web asks first unless you
gave it full access.

"Start a build from this" (or saying "build me..." from a page, research or conversation)
shows what goes along so you can inspect and edit it first, then starts a Build thread right
away in the project. Its card appears at once and offers **Open page** when the result is
ready. A build started from Browse changes files in its own project by itself and asks before
running commands. What you did in the earlier Build is still there.

Browse, Research and Build each keep their own conversations. Moving one to another place is
always your choice, and looking at one never lets it change code.

## Notebooks

![A map of notebook pages as coloured lights, each reflected as in water, with lines between the pages that link to each other](docs/readme/notebook.webp)

Each project has notebooks of its own. Keep a passage from a page, or an answer with its
sources, and find it later by searching every page. Pages can link to each other with
`[[` and a name, and a page lists who links here. Tags, a map of the links, and a table
or a board of properties sit with the library. A notebook can keep templates and a page
for today. **Import a folder of Markdown** brings in an Obsidian vault, and
**Import a Notion export** takes the zip that Notion exports. [A short guide](docs/GUIDE.md) has the keys for this and for the rest of
the first things people do.

## A sky that keeps your time

![One bank of clouds passing from dawn through day, dusk and evening to night](docs/readme/sky.webp)

The sky on the start screen is the sky outside. It turns to dusk and night with your clock,
and if you choose a place, it rains and snows when it does there.

## Moving in takes a minute

![The first start of Nagi: a dawn sky, and a welcome](docs/readme/welcome.webp)

The first start asks a few things and lets you skip any of them. Connect the assistants you
already have (or skip and use Nagi as a browser), bring bookmarks and history over from
Chrome, Edge, Firefox and other browsers, import notebooks or T3 Code threads, choose where
your passwords live (Bitwarden, 1Password, Proton Pass, or Nagi itself), set up your modes,
and pick how it looks. All of it is in **Settings** later.

Coming from [T3 Code](https://t3.codes)? Choose **From T3 Code** during first start or in
**Settings**, **General**. Nagi copies the threads you pick into their projects and trusts
those projects so you can read or carry on with them in Build, while T3 Code keeps its own
copy and nothing leaves this computer.

## Yours, and on your computer

Several people can share one Nagi. Each user has projects, notebooks, conversations, history,
passwords, website sign-ins, themes and settings of their own. Add one from the mark at the top
of the start screen or in **Settings**, **Users**. Switching saves everything and starts Nagi
again, and Nagi can ask who is here each time it opens. This keeps things apart, not secret:
anyone who uses your Windows account can open any user, and an assistant's sign-in is the same
for everybody. A backup is a copy of the whole folder `%LOCALAPPDATA%\app.nagi.desktop`, made
while Nagi is closed. It holds every user, but not project folders that are elsewhere.

Everything Nagi keeps is in your Windows profile. It has no account, no server and no
telemetry of its own. A page is only sent to an assistant when your question is about it, or
when you choose to send pages with every question, and it goes through the assistant you
already use. Nagi itself asks only for these: filter lists for
Mist, whether a newer version is out, the weather if you chose a place, your password
manager's extension if you chose one, the speech model if you want to dictate, and Microsoft's
check of dangerous sites if you turn it on. Suggestions as you type come from your own history.
[The privacy page](PRIVACY.md) lists each of them and how to turn it off, and
[the security notes](docs/SECURITY.md) say what is and is not protected.

## Install and update

![The installer: a moonlit sea, and one button](docs/readme/installer.webp)

[Download the installer](https://github.com/suzu-titor/nagi/releases/latest) and run it. The
wind drops, the sun comes up, and Nagi opens. It is not signed with a Windows certificate yet,
so Windows asks before it runs: choose **More info**, then **Run anyway**. Windows 11 already
has the WebView2 runtime it needs. `nagi-setup.exe /S` installs without a window.
[The code signing policy](docs/CODE_SIGNING.md) says how to check the download, and what is
planned.

Nagi asks GitHub once a day whether a newer version is out, and tells you. **Settings**,
**General** installs it, or turns the question off.

## Dictation

Press the microphone in a message box, or **Ctrl+Shift+M**, and speak. The words appear at the
caret each time you pause. Press it again or Escape to stop. Nothing is sent until you send it.

Speech is turned into text on your PC, by [Whisper](https://github.com/ggml-org/whisper.cpp).
The first time, Nagi asks to download its model, 60 MB from Hugging Face. The sound is never
saved. Choose the language, delete the model or turn dictation off in **Settings**, **AI and
agents**.

## Build it yourself

You need Node 24, pnpm 10, Rust 1.92 or newer, the Visual Studio C++ build tools, and CMake and
LLVM for the speech engine. Windows 11 includes the WebView2 runtime.

```
pnpm install
pnpm dev
```

`pnpm build` makes the app at `src-tauri/target/release/nagi.exe` and a plain
installer in `src-tauri/target/release/bundle/nsis`. `pnpm build:setup` puts that
one into the window with the sea, as `nagi-setup.exe` beside it. Neither is signed,
so Windows warns before they run.

[A short guide](docs/GUIDE.md) has the first things to do, [the architecture notes](docs/ARCHITECTURE.md)
say how it fits together, and [CONTRIBUTING.md](CONTRIBUTING.md) how to work on it.

## More

<details>
<summary><b>Try it with a sample project</b></summary>

Choose **Try the sample project** on the first screen. It is a tide timetable for an invented
harbour, with a live page that opens right away and a finished research notebook already in
Research. The sample is created trusted so its preview and builds can start; folders you open
yourself stay untrusted until you allow them.

1. Follow **Read the harbour guide** at the foot of the timetable. Press **Ctrl+J**, ask when
   a boat drawing 1.5 m can cross the sill, check what will be sent, and choose **Send**. This
   needs Claude Code or Grok installed and signed in.
2. Choose **Save to notebook** under the reply to keep it with its sources. Then say "build
   me..." or choose **Build from this**, check what goes along, and ask for the sill crossing
   times to be added.
3. Watch the build card update, choose **Open page** when it finishes, then switch to
   **Build** to inspect the diff, **Keep** it, or **Undo files** without losing the
   conversation.

To make a copy in a folder of your own, run
`node scripts/sample.mjs <new folder>` and open it with **Open folder**.

</details>

<details>
<summary><b>Speed and memory</b></summary>

Two runs of one release build of version 0.3.0, measured on 25 December 2026 with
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

</details>

<details>
<summary><b>Known limits</b></summary>

- Windows 11 only.
- An agent's copy leaves out ignored files (including installed dependencies),
  submodule contents, and new files that are locked, over 5 MB or look like
  secrets, such as `.env` or `credentials.json`.
- Mist hides and blocks by public lists. A site that sends its ads from its
  own address can still show some.
- Browse and Research can ask Claude, ChatGPT, Grok or Kimi. Gemini works in Build only,
  because it can't be asked with its tools off yet.
- Apps in the side rail are ordinary websites. One that needs something WebView2
  lacks, such as a sign-in that refuses embedded browsers, will not work.
- A Browse or Research conversation holds up to 200 messages. After that you start
  a new one.
- A sleeping tab with back and forward history, typed text or embedded frames
  keeps its memory.
- Pages opened with **Open page** from Build keep their address after a restart.
  A custom dev-server preview whose address changes between runs can still break
  a saved source link.
- Notes, conversations and sessions are stored unencrypted in your Windows
  profile.
- A new version is only installed when you choose it, and the agents still working then
  are stopped.

</details>

## Licences

Nagi is open source under the [MIT licence](LICENSE). Build is based on open source
[T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc. (MIT); Nagi is unofficial
and not affiliated with or endorsed by them. Other people's work that ships in the app keeps
its own licence and is listed in [the third-party notices](THIRD_PARTY_NOTICES.md).

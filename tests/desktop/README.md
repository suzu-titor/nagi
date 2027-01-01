# Desktop tests

These drive the built app through WebView2's debugging port, on a disposable
data folder, with no internet and no real assistant.

Build once with `pnpm build` (or set `NAGI_EXE`), then run one part:

    node --test --test-reporter=spec tests/desktop/reading.mjs

`frame.mjs` sends messages to the real window and, with `NAGI_REAL_INPUT=1`,
moves the real pointer when nobody is at the computer. It puts the window on
screen for a moment, so it is run by hand.

`sheets.mjs` takes a while at every scale. `NAGI_SHEETS_SCALE`, `NAGI_SHEETS_PART`
and `NAGI_SHEETS_LOOK` choose one scale, a share of the arrangements and a theme.

All parts, two at a time (use 1 when memory is short):

    node --test --test-concurrency=2 --test-reporter=spec tests/desktop/{journey,modes,layout,reading,research,home,newtab,apps,delegation,review,restart,ending,upgrade,keyboard,failures,settings,settings-looks,everyday,page-tools,sky,shield,threads,handover,linked,all-pages,dictation,users,smartscreen,groups,sticky,permissions,incognito,browsing,sessions,modes-places,modes-projects,modes-work,t3-busy,t3-no-copy,passwords}.mjs

Pictures and logs go to `.local/desktop/<part>`.

| File                 | What it proves                                                                                                         | Simulated CLI     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `journey.mjs`        | Article to summary, follow-up, note, Build draft, two concurrent helpers, partial accept, return and restart           | yes               |
| `modes.mjs`          | Browse, Research and Build with conversations of their own: list, filter, restart, copy, move, research, Build task    | yes               |
| `layout.mjs`         | Tabs, app rail and side panels arranged independently, tab-bar right-click menu, scroll kept, reset with Undo          | no runs           |
| `reading.mjs`        | Asking without Git or trust, typed questions, pages with every question, sites turned off, PDFs, citations, two tabs   | yes               |
| `research.mjs`       | Collecting pages and files, highlights, asking across sources, a cited summary, side by side, a brief, and a restart   | yes               |
| `home.mjs`           | Starting research from a question with tabs, a file and a notebook, notebook pictures, View all, an unsent question    | yes               |
| `newtab.mjs`         | New tab search focus, widgets, clock style, dragging, running timer and restart                                        | no runs           |
| `apps.mjs`           | App rail, isolation, popped windows, sign-in popups, sleeping tabs and restart                                         | no runs           |
| `delegation.mjs`     | Simultaneous permission questions, cancelled helpers, one helper at a time, approving every change to a file           | yes               |
| `review.mjs`         | Stale and overlapping changes, the project left alone                                                                  | yes               |
| `restart.mjs`        | A CLI that reports tools, noise, crashes, sign-out, a killed app, settled and archived conversations                   | yes               |
| `ending.mjs`         | Closing in the middle of an answer, a crash of the interface and a killed app leave no process of Nagi's behind        | yes               |
| `upgrade.mjs`        | An old database keeps notes and runs, and files nothing by itself (`NAGI_OLD_DB`, or `.local/fixtures/cycle1.db`)      | no runs           |
| `keyboard.mjs`       | Keyboard-only use and accessible names at two widths                                                                   | yes               |
| `failures.mjs`       | Offline, a password prompt, refused addresses, no assistant, damaged data                                              | no runs           |
| `settings.mjs`       | Browsing settings take effect and are still there after a restart: search, history, downloads, permissions, keys       | no runs           |
| `settings-looks.mjs` | Appearance, theme files through the real file dialog, AI choices, builds at once, citations and notebook rows          | yes               |
| `everyday.mjs`       | Things kept when closing at once, downloads, site questions, notices about conversations, app windows after a restart  | yes               |
| `page-tools.mjs`     | Finding words on a page, in a split and in a PDF; a size per site, after a restart, by default and cleared             | no runs           |
| `sky.mjs`            | The start screen at every hour and in every weather, less motion, the Christmas themes, and its choice in Settings     | no runs           |
| `shield.mjs`         | Ads and trackers stopped, the report on them, a listed host as the page, per-site off, and the switch after a save     | no runs           |
| `passwords.mjs`      | A made-up manager: which page its background is told is in front, and how quickly its sheet opens                      | no runs           |
| `threads.mjs`        | threads from a made-up T3 Code: chosen in Settings, read in Build, carried on with, and not brought twice              | simulated         |
| `handover.mjs`       | A research and a build started by a message in Browse: searches and pages read without sign-in, a report, a restart    | yes               |
| `users.mjs`          | Users with projects, sign-ins and notes of their own: switching, a damaged list, who is here, links, deleting          | no runs           |
| `dictation.mjs`      | Speech from a sound file written into every message box, off when minimized; needs `NAGI_SPEECH_TEST` for that part    | no runs           |
| `linked.mjs`         | A folder of Markdown brought in, links and who points to a page, templates, today, Ctrl+K, and a restart               | no runs           |
| `all-pages.mjs`      | Properties of pages, all pages as a table and a board, cards moved by key and by hand, and a restart                   | no runs           |
| `smartscreen.mjs`    | SmartScreen off by default, opt-in restart, tabs/apps sharing, HTTP 4xx/5xx non-warning and window.close() offline     | no runs           |
| `incognito.mjs`      | Private cookies and storage, popup isolation, closing the last window, raw data checks and crash recovery              | no runs           |
| `browsing.mjs`       | Links opened behind their page, a known address finished in the field, and the keys of tabs                            | no runs           |
| `windows.mjs`        | A tab pulled out with its page, put back, moved and closed; a mode held out of the switch; closing with windows open   | no runs           |
| `windows-modes.mjs`  | A build, a terminal, an unsent message and the notebook in windows of their own; another project; the way back         | simulated         |
| `groups.mjs`         | Tab groups made, dragged, folded, closed and brought back; the volume of a tab in the page, a frame, and a restart     | no runs           |
| `sticky.mjs`         | A note over a page that goes on, dragged, kept through a crash and a restart, in Build, and on the wall in Research    | no runs           |
| `permissions.mjs`    | What a build may do by itself, and its requests answered from Browse while the page there goes on                      | simulated         |
| `sessions.mjs`       | Build conversations in one process: resumed after a restart, steered, in line, stopped, choices, crash, flood, files   | simulated         |
| `tools.mjs`          | Tool servers for builds: added, tested and handed over, and the skills and commands an agent brings along              | simulated         |
| `player.mjs`         | The player for what plays out of sight, in a page, a frame and a floating video, and sites as tiles over the tabs      | no runs           |
| `modes-places.mjs`   | Modes: opening, making, a key for each, their order, what each keeps, archiving, removing and undoing it               | no runs           |
| `modes-projects.mjs` | Eight projects with sixty tabs in the sidebar: folded, loaded only when shown, tabs and projects moved by hand         | no runs           |
| `modes-work.mjs`     | Work behind another mode: seen, answered and visited from there, the way back, and what a restart cut off              | simulated         |
| `tasks.mjs`          | Scheduled builds: by hand, at their time, missed while closed, waiting for a yes and for the plan's limit              | simulated         |
| `t3.mjs`             | Build, the service: conversations, permissions, tools, no secret for agents, nothing for websites, restart, no orphans | simulated         |
| `t3-files.mjs`       | Build: what a turn did to the files, kept, undone, brought back, from a copy, without Git, and its page in a tab       | simulated         |
| `t3-older.mjs`       | Build: conversations from before it, scheduled tasks, and the quiet start of its database                              | simulated         |
| `t3-busy.mjs`        | Build on a busy PC: the agent waits for the copy of the files. Started from Browse, Build never on screen before       | simulated         |
| `t3-no-copy.mjs`     | Build: a turn whose files could not be copied before says that it can't be undone                                      | simulated         |
| `handover-build.mjs` | A build from Browse in the service: its card, permission, Stop                                                         | simulated         |
| `whole.mjs`          | The rest of the first day: modes, projects, the Bag, an older Build conversation, work from the corner, a restart      | simulated         |
| `frame.mjs`          | The window's frame: hit testing at four interface scales, maximize, minimize, fullscreen, close                        | no runs           |
| `sheets.mjs`         | Equal gaps and corners in 36 arrangements, pages cut to their sheets at four scales, also while a panel is dragged     | no runs           |
| `check-cli.mjs`      | The simulated CLI itself. Needs no app                                                                                 | it is the subject |
| `t3-ends.mjs`        | Build: its service and an agent at work end with Nagi                                                                  | simulated         |
| `t3-copy.mjs`        | Build in a copy of a project: added to it, taken out again, discarded, and its page                                    | simulated         |
| `t3-corner.mjs`      | Build: requests answered from the corner while in Browse, and a search on the web that waits for a yes                 | simulated         |
| `t3-first.mjs`       | Build: the first start with the empty database that ships and with one made there, and how long each took              | simulated         |
| `t3-ready.mjs`       | Build: assistants of this PC are there, one that is not ready says so and leads to its sign-in, none replaces it       | simulated         |
| `parity-spell.mjs`   | A misspelt word on a page offers a correction, on both engines                                                         | no runs           |
| `parity-print.mjs`   | A page written to a PDF, and the engine's print window called off                                                      | no runs           |
| `parity-files.mjs`   | A file chosen in Windows' dialog, dropped on a page, and a drag started on a page                                       | no runs           |
| `parity-ask.mjs`     | Notifications, a refused place, a password prompt, and a certificate nobody trusts                                     | no runs           |
| `parity-input.mjs`   | The accessibility tree of a page, IME text, and picture-in-picture                                                     | no runs           |

Selectors for the window around the conversation are in `ui.mjs`.

The simulated CLI (`simulated-claude-cli/`) is not Claude Code. It shows that
Nagi handles what it is sent, not that a real provider behaves this way. Words
in a request choose its path; the list is at the top of the file.

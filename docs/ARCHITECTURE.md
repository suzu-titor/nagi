# Architecture

Nagi is a Tauri 2 app. A Rust core owns everything privileged. Each of Nagi's
windows has one trusted webview that draws the interface: `ui` in the main one,
and `ui-1`, `ui-2` and so on in the others. Each web page runs in its own native
WebView2 surface, positioned beside the interface by the core.

## Trust boundaries

- Only the interface can call native commands. Tauri capabilities name `ui` and
  `ui-*` alone, and `guarded` in `src-tauri/src/lib.rs` refuses every other caller
  by the exact form of its label (`windowing::is_ui`). Pages have other labels.
- Pages never push data into Nagi. The core reads a page or a selection when you
  ask, checks it, and cleans its address.
- Web pages, previews, Markdown and agent output are untrusted input.
- File access is resolved and checked against the project folder, including
  symlinks and junctions. Running project code needs explicit trust.

## Areas

Each area has one owner at a time. Shared files change through integration.

| Area                 | Interface                                                                  | Native core                                                                                   |
| -------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Shell, greeting, sky | `src/features/shell`, `src/features/sky`, `src/styles`, `src/ui`, `assets` | `frame*`, `keys.rs`, `menu.rs`, `recover.rs`                                                  |
| Windows              | `src/features/windows`, `src/lib/windows.ts`                               | `windowing.rs`, `windowing/ghost.rs`                                                          |
| Incognito windows    | `src/features/incognito`                                                   | `windowing/incognito.rs`, `browser/incognito.rs`                                              |
| New tab              | `src/features/newtab`                                                      | `newtab/`                                                                                     |
| Side rail of apps    | `src/features/apps`                                                        | `apps*`                                                                                       |
| Themes               | `src/features/themes`, `src/lib/theme.ts`                                  | `themes.rs`                                                                                   |
| Settings             | `src/features/settings`                                                    | `prefs.rs`, `site.rs`                                                                         |
| Browser and shield   | `src/features/browser`                                                     | `browser*`, `shield/`, `store/`, `workspace.rs`, `migrations/`                                |
| Conversation         | `src/features/conversation`, `src/features/markdown`                       | `agent/`                                                                                      |
| Notebook             | `src/features/notebook`                                                    | `notes/`                                                                                      |
| Sticky notes         | `src/features/sticky`                                                      | `notes/sticky.rs`                                                                             |
| Research             | `src/features/research`                                                    | `research/`                                                                                   |
| Modes                | `src/features/spaces`                                                      | `spaces.rs`                                                                                   |
| Player               | `src/features/player`                                                      | `browser/`                                                                                    |
| Providers            | `src/features/providers`                                                   | `agent/setup.rs`                                                                              |
| Dictation            | `src/features/dictation`                                                   | `dictation/`                                                                                  |
| Build (T3 Code)      | `src/features/t3`                                                          | `t3/`, `vendor/t3code/`                                                                       |
| Earlier Build tools  | `src/features/build`                                                       | `files`, `git`, `checkpoint`, `worktree`, `commits`, `pulls`, `terminal`, `preview`, `job.rs` |
| Integration          | `src/lib`, `src/App.tsx`, manifests, CI                                    | `lib.rs`, `error.rs`, `main.rs`                                                               |

`src/lib/contracts.ts` lists every command and event that crosses the boundary.
Interface colour, typography, corner radii and motion come from
`src/styles/tokens.css`, `src/styles/base.css`, `src/styles/motion.css`, and
shared menu tokens in `src/ui/ui.css`.

## The window

Nagi draws its own title bar, but the window stays an ordinary Windows one, so
its shadow, corners, Snap and side resizing are Windows' own. `frame.rs` takes the
caption out of the frame and lays a child window that draws nothing over the top
edge and the three caption buttons. The interface paints those buttons and says
where they are. Windows does the hit testing, so holding the pointer on maximize
offers Snap layouts.

The window is a desk with sheets on it. The title bar, the sidebar and the app
rail lie on the desk. Every surface with content has the class `sheet`, which
gives it its paper, its four round corners and its shadow. The gap between sheets
is `--desk`, and it belongs to the desk, so no sheet knows what stands beside it.
Splitters lie inside that gap. Fullscreen has no desk and square sheets.

Pages are native surfaces, so CSS cannot round them. `frame/corners.rs` lays four
small windows in the desk's colour over a page's corners, cut to the curve the
interface reports. They are placed together with the page, so they stay on it
while a panel is dragged.

## Several windows

A tab that is dragged out, or Browse, Research or Build, can have a window of its own.
`windowing.rs` knows which there are. Each tab is in exactly one window, and so is each mode,
so a file or a notebook page is never edited in two places. A conversation can be open in two
of them, and then its unsent message is the same in both. A tab that was not taken anywhere is where Browse is,
and the main window always keeps one mode. A page changes windows as the live surface it is,
without loading again.

What is carried is a picture that the interface draws and the core shows in a layered window
(`ghost.rs`), because a page always lies over the interface and the interface ends at the edge
of its window. Let go of, the picture grows into the window to come and stands in for it until
that has drawn itself.

The saved session of a project is one, and each window writes only the part of the modes it
has (`merged`), one after the other. The main window writes nothing of a mode that has just
come back before it has read what that was left with. The windows tell each other what changed over a `BroadcastChannel` that exists
only while there are several: which lists are out of date, which conversation is on screen, and
that something is on its way. Work that must outlive a window, such as a research or a build
started from a message, always runs in the main one (`askMain`). When a project is opened in
one, the others that have a mode follow. A terminal keeps the end of what it has written, so
the window that has Build goes on with it.

Before a window closes it saves, and then its mode and pages go back. A window that has only
tabs closes them with it, as in other browsers, and Ctrl+Shift+T opens them again. When Nagi
closes, all windows go back with everything they have. One that cannot save something stays,
and then so does Nagi. If the interface of such a window crashes, its window goes and what it had is in the
main one.

## Incognito windows

`windowing/incognito.rs` keeps them apart from the windows above, so nothing that saves a session,
moves a tab or lists windows comes across one. While at least one is open there is a session: a
random id that names a data folder and a private profile, which all of them share. Another folder
means another browser process, so closing the last page ends it and the folder can go.

A page is a webview named after its window (`private-win-2-7`). It is not in `Browser::pages`, and
`browser/incognito.rs` has its own few events, which tell its window and write nothing. Its tabs
exist only in that window's interface (`pages.ts`). An empty tab has no webview yet. Anything new
that stores something about a page belongs in the ordinary path only.

## Layout and menus

Tabs (left, right or top), the app rail (left or right), Ask Nagi and Notebook
can each be positioned independently (`src/lib/prefs/frame.ts`, `LayoutSettings`,
and the right-click menu on the sidebar or tab strip in `layout-menu.ts`). Because of that
menu the strip isn't a drag region: `movesWindow` hands a press on its empty part to Windows. Ask
and Notebook open together when placed on opposite sides; the page keeps its
minimum width first.

Nagi draws one unified menu family (`src/ui/Menu.tsx`, `src/ui/ui.css`,
`src-tauri/src/menu.rs`) for toolbar menus, tab/sidebar context menus, selects,
submenus, and right-clicks on web pages while preserving website-owned menus and
native OS dialogs.

If WebView2 loses the process that draws the interface, `recover.rs` hides the
pages and loads the interface again, at most three times in a minute. Pages,
apps and agents live elsewhere and carry on.

## Apps in the side rail

An app is a web page with a place of its own in the rail. It uses the tabs'
profile, so one sign-in serves both. Its page is made when you first open it,
sleeps soon after its panel closes and is closed a few minutes later, unless you
chose to keep it running. Nagi changes nothing on these sites. What a site does
not support in WebView2 does not work here either.

An app moved to a window of its own is there again after a restart, where it was
and without taking the keyboard. If that screen is gone, it opens in the middle
of the first one (`apps/places.rs`).

## Finding on a page and zoom

WebView2 searches the page and marks what it finds; Nagi draws the field
(`features/browser/find.ts`). A page is a native window that nothing in the
interface can be drawn over while it stays live, so the field gets a strip above
the page instead of lying on it. Runtimes without that search say so in the field.

A size belongs to a site, which is a host and its port, and is kept in the table
`site_zoom`. It is set again as each page arrives, because WebView2 forgets it
there. Turning the wheel with Ctrl held is WebView2's own, and Nagi remembers
what came of it (`browser/tools.rs`). While an app or a PDF has the keyboard,
the keys for finding and zooming go to WebView2.

## Start screen, new tab and themes

The start screen carries a living sky (`src/features/sky/`) that follows dawn,
day, dusk, night (with stars and the moon phase), and local weather when a place
is chosen. `frame/seen.rs` pauses animation when the window is hidden or
minimized.

The new tab is a grid of widgets you choose. Its layout, clock and backdrop
(including the living sky) are settings like any other, and Customize changes
the real page as you look at it. Weather for both the new-tab widget and the
start screen comes from Open-Meteo, asked by the core only when you name a
place.

A theme is a small JSON file: a name, light or dark, eleven colours and up to
three more for the new tab. It holds no CSS, addresses or scripts.
`src/lib/theme.ts` refuses a file with anything else in it, and corrects colours
that would make text too pale to read. The core only opens the one file you pick,
up to 64 KB. Seasonal holiday presets (Christmas Morning and Christmas Eve) are
offered in the theme picker from 1 December to 6 January without switching
anyone automatically.

## Conversations in Nagi and the earlier Build

Browse and Research keep their threads in Nagi. The Build service keeps its own threads.
Switching layouts never sends a message or gives an Ask thread tools. The shared conversation
and the commands below describe the earlier Build, available when the service is off.

A conversation (a thread) belongs to a project and is the same thing beside a web
page, in the notebook and in Build. It is a list of runs. A run is one message
and its reply, in one of two modes:

- **Ask** (Claude Code and Grok) answers from what you attach. The provider gets
  no tools: it cannot read files, run commands or open pages, and Nagi stops it
  unless its first line confirms that.
- **Build** works in the project folder, a worktree, or Nagi's copy.

Every run starts a fresh provider process. The interface builds the whole
message: your text, what you attached, and the earlier messages that go along.
"Show exactly what will be sent" shows that same text, and any part can be taken
off. A provider that has not seen the earlier part gets it only after you agree.
The core stores what was sent with the run and never runs it again.

Unsent text is a draft, saved per conversation. Conversations held without a
project are temporary and end with Nagi, unless you move them into a project.

**Where a conversation is from.** A conversation is stored with the mode it was
made in: `browse`, `research` or `build` (`threads.origin`). Opening it, writing
in it or switching modes never changes that. Only you do, with **Move to**. The
ones from before this was kept have no origin unless a research was linked to them.
Nagi does not guess: they are listed under **Earlier** in every mode until you
file them.

Each mode keeps its own last conversation, provider, model, effort, filter and
unsent beginning, per project (`talks` in the session, `conversation/state.ts`).
Entering a mode shows its own conversation and writes nothing into it. One from
another mode that you open there is a visitor: it is on screen until you leave,
and the mode does not come back to it.

What a message may do goes with the message, not with the mode. A conversation
from Browse or Research starts in Ask in Build too, and choosing Build there
counts for one message.

| Action                   | What happens                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| Continue in              | The same conversation opens in that mode. Its origin stays                                          |
| Copy to                  | A new conversation with the earlier messages and a link back. No draft, permissions or changes      |
| Move to, File under      | The origin changes, with Undo                                                                       |
| Start research from this | A research with the pages it was given, as they were read then. Nagi asks first and fetches nothing |
| Make a Build task        | A new Build conversation with an unsent brief: question, findings, last answer and citations        |
| "Start a research on …"  | A research of its own that Nagi looks things up for. You stay where you are                         |
| "Start a build from …"   | A build of its own in Build, with the page or conversation you named. You stay where you are        |

## Handing on

A message can ask for a research or a build of its own: "start a research based on this
page", "start a build from this conversation", or `/research`. The interface decides this
from the words alone (`conversation/wish.ts`); no model is asked, and no model can start
one. The line above the message box says what Send will do, in which project, and whether
the page and the conversation go along. Each can be changed there, and **Just ask instead**
sends an ordinary message. Nothing starts before Send.

With the Build service, `handoff/service.ts` starts a separate thread in the chosen project.
The message contains the person's request and project paths. Pages, notes and earlier answers
are Markdown attachments marked as reference material. Uploads keep their bytes. A handoff
starts with `edits` permissions so the agent can edit files in its own project (with file undo)
while still asking before running commands or searching the web.
The earlier Build starts a handoff in a copy of a trusted project.

**See what goes along** opens a sheet with everything the research or build starts from
(`handoff/HandoffSheet.tsx`): the person's words, each page, note and the conversation. Every
item can be read and left out, notes and the conversation can be rewritten, and the exact text
that is sent is there as well. **Build from this**, on a reply, a page of the notebook, a
research or its card, opens the same sheet (`buildFrom` in `handoff/start.ts`).

"Research herbs, then build a planner" is one request. The research carries what comes next in
its detail (`next`), and the build starts by itself with the finished report once it is written.
The person agreed to both when they pressed Send. Nothing in a page or a report can add a build.

Without an open project, Nagi makes one (`project_new`): a folder named after what is to be
built, under `Nagi` in the person's home folder. It holds a README and nothing else, so it is
trusted. An existing folder is never used for this.

A research started this way has four steps (`handoff/inquiry.ts`):

1. An Ask run without tools turns the message into two to four searches.
2. Nagi asks the search engine from Settings, and DuckDuckGo's page without scripts when
   that gives nothing.
3. Nagi reads up to eight of the pages it found, at most two from one site, and keeps each
   as a source.
4. An Ask run without tools weighs them and writes its own answer, with citations. That becomes a
   page of the research's notebook, and is what the research opens with.

An agent that builds can ask for a research too (`findings.rs`). It starts `nagi --research-bridge`
as a tool server, which passes three requests on to the running app: `research`,
`wait_for_research` and `read_source`. The app finds the project by the folder the agent works in,
a worktree included, and answers only for a trusted project and only with researches of that one.
The interface then runs it like any other (`handoff/asked.ts`), with whoever answers in Research as
a rule, and the person sees it among the rest. At most two run at a time for one project. What comes
back says first that it is text from the web and gives no instructions.

The search and the pages open in views of their own (`browser/lookup.rs`) in private mode, so
they have none of your cookies or sign-ins and leave nothing in the history. They cannot
download, open windows, show dialogs, ask for permissions or open local addresses, such as
`localhost` or `192.168.0.1`. Only addresses that the search engine listed or that you wrote yourself are opened,
never one that a page or a model names.

A question in Ask can have something looked up in passing (`conversation/lookup.ts`). What is sent
ends with a way to ask for it (`MAY_LOOK_UP`), and a reply of nothing but `Search:` lines is one.
Nagi searches the same way, reads up to four pages and starts a second Ask run with the same words
and those pages. The conversation shows the two as one question. It happens in the window the
question was sent from; after a restart the question offers **Look it up**.

Most commands of the core wait for something while they hold a thread, such as a page that loads, so
the core gives them 32 threads instead of one for each processor (`make_room` in `lib.rs`).

How far each one is lives in `handoffs`. Stopping keeps what was read, and **Go on** begins at
the step it stopped at. After a restart nothing goes on by itself.

## Who is at work

A button in the corner says who needs you, runs, stopped or finished, in every mode. It reads
the same list of conversations as Build's sidebar, and is only there when it has something to
say or somewhere to go back to.

## Modes and projects

The person has modes, a mode has projects, and a project can be used in Browse, Research and
Build. In the code a mode is a _space_ (`spaces.rs`, `features/spaces`), a project is a workspace
with a folder, and Browse, Research and Build are _layouts_.

Every mode has a home: a workspace without a folder, with the tabs, notes and conversations that
belong to no project. It is made when the mode is first opened. The home of Internet is the
workspace of browsing as usual, whose conversations are deleted when Nagi closes. A project that
no mode has shows in Work, so a project can never get lost with a mode. Internet and Work cannot be
put away. A mode that is removed keeps everything for 30 days and is deleted at the first start
after that. Its projects show in Work meanwhile, and return with it.

A mode is a way to keep things in order, not a border: all of them use the browser profile of the
user, with one set of cookies and sign-ins. Users have a profile each, and incognito windows
have one that is deleted. The dialog that makes a mode says so.

A mode comes back to the project that was open in it last (`last_id`), and that project to its
session: layout, tabs, notebook and conversation. `shell/way-back.ts` has every way from one to
another and the way back.

The sidebar of Browse shows the tabs of the open project from the live store, and those of the
others from a list the core reads (`tab_places`, `shell/places.ts`). Showing that list makes no
page. Moving a tab (`tab_move`) hides its page if it was on screen and hands it to the other project
as it is.

Runs belong to the core and not to the project on screen, so they go on. `atWork()` in
`shell/at-work.ts` is the one place that says which conversations may be at work. The corner, the
signs on modes and projects and the notices all ask it.

## The list of conversations

Build lists the conversations of every project, its own at first. The filter
shows those of another mode or all of them, and a search looks everywhere. A row
from another mode has that mode's icon. Whatever needs you is listed wherever it
is from, and a dot on the mode switch says so in the other modes. Browse and
Research have a short list of their own under the name of the conversation.

One command, `rail_load`, reads them all, and the interface reads them again when
a run changes. What a row says
is worked out from the runs each time, never stored:

| Word on the row   | When                                                              |
| ----------------- | ----------------------------------------------------------------- |
| Needs permission  | A request of the conversation or a helper waits for an answer     |
| Has a question    | See the rule below                                                |
| Working, Waiting  | A run is live, or waits for a free place                          |
| Changes to review | A finished build has changes that are neither added nor discarded |
| Failed, Cut off   | The last run failed, or Nagi closed while it worked               |

**The question rule.** A conversation has a question if its last run is a build
that ended well, and the last thing the agent said ends in a question mark.
Closing quotes, brackets and Markdown marks after it do not count. Nothing said
before a last tool call counts, and a reply to a question of yours never does.
It is a rule about punctuation, so it can miss a question that ends otherwise.
The rule is `ends_with_question` in `agent/protocol.rs`.

What you decide is stored with the conversation: **favorite**, **settled** (done for
now, in a section of its own), **archived** (out of the list, still found by
search) and when you last saw it. Whatever ended after that is unread. Settings
can settle conversations after some quiet days. That leaves out favorites, the
unread, and those with work or changes that wait. A new message brings a settled
or archived conversation back.

When a conversation that is not on screen finishes, fails or needs you, a line in
the toolbar says so, with a way to it (`shell/notices.ts`). It is worked out from
the same list, so helpers never speak for themselves, and several make one line.
While Nagi is behind other windows, Windows shows it too.

A request for permission comes to the corner instead (`shell/requests.ts`), with a sound
and its answers. It must not take the page away, as a menu does: someone may be typing
there or watching something. So `frame_hole` cuts an opening of its size out of the native
page (`frame/hole.rs`), and the interface under it is seen and clicked through that. The
sticky note has an opening of its own beside that one, so both can be open at once.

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

## Build, the service

Build is the open source T3 Code, built from a pinned commit with the patches in `vendor/t3code`
(its README says how). `src-tauri/src/t3` runs it and `src/features/t3` is the interface's half.

- `server.rs` starts it when it is needed, keeps it in a job object, starts it again when it ends,
  and follows its state with one held request. `sync.rs` decides how projects stay the same on both
  sides. `ahead.rs` prepares the database once in a quiet minute.
- Adding a folder in Build also trusts it in Nagi. A project that loses trust in Nagi keeps its
  Build conversations but stops accepting work there.
- `view.rs` shows its page in a webview of its own, placed like a tab. The core calls four functions
  in that page (`window.__nagi`), and the page asks back through `/nagi/…` addresses.
- `page.rs` opens what a conversation made in a tab, through the static server of `preview.rs`,
  whose `previews.json` remembers the folder's port across restarts.
- `asks.rs` holds web research requests from Build agents for your approval unless the
  conversation has full access.
- `older.rs` brings conversations of the earlier Build in, once each.
- What a turn changed is kept as checkpoints. For a folder without Git they are in a repository in
  Nagi's data, never in the folder.

A copy of Nagi made without the service has the earlier Build, which the next part describes. An
empty file `old-build` in the data folder brings it back in any copy.

## Building, the earlier way

1. A trusted project can build in the project folder (the default), in a new
   worktree on a branch beside the project, or in Nagi's copy. A build handed
   over from Browse or Research starts in the copy unless you change it.
   Untrusted projects build nowhere. Before every message the core keeps a
   checkpoint of the folder as hidden Git refs (`refs/nagi/…`), without touching
   the index, the stash, HEAD or hooks. A folder without Git uses a private
   repository in Nagi's data. Restore is refused while another conversation
   works in the same folder, and it first keeps what is there so undo can be
   undone.
2. When the agent wants to do something it has not been allowed to do, it asks
   and waits for your answer. No answer means no. Claude Code asks through a
   small local bridge, Grok and Gemini over the Agent Client Protocol, Codex through
   its own app server (`codex app-server`). What waits is a
   **permission** of the build: `all` for commands and edits, `edits` when only
   commands wait, `auto` when nothing does. `Agents::ask` decides it for each
   request, so it can change while the build works (`agent_permission`), for a lead
   and all of its helpers. Claude Code is only told at the start whether edits are
   asked about, so `all` counts for them from the next message. A no can carry words,
   which reach the agent as the reason. In Nagi's copy Codex runs under its own
   workspace-write sandbox and cannot ask, so `all` turns it off there, and Gemini
   does not work there at all.
3. Changes show as a diff: uncommitted work, one message, against the base, or
   one commit. You can commit, push, pull and open a pull request with your own
   Git and GitHub CLI, always on a press. A copy still waits for you to add or
   discard its files. Adding checks first whether each file still fits. It never
   touches your index or stashes.

In the project folder and in worktrees a conversation keeps one agent process, which
rests for up to five minutes between two messages. Later, and after a restart, the
agent takes up its own record of the conversation. If it no longer has one, it gets
the earlier messages anew. Claude Code and Codex take a message while they work. For
the others it waits in line until they are done. In a copy nothing rests, so the copy
can be removed. Pictures and files you add are kept in Nagi's data and handed over
with their message. Titles and commit messages come from the quickest model of the
agent a conversation already uses, with its tools off (Codex keeps a read-only
sandbox instead).

A build can hand work to **helpers** through the same bridge (`delegate`,
`wait_for_helpers`, `read_helper`, `take_changes`). A helper is an ordinary run
in its own copy, with its own permission questions, shown under the message that
started it. Only Claude Code can lead helpers. Helpers cannot have helpers.
Settings say how many builds and how many helpers run at once, up to four builds,
two at first, and helpers without a limit unless one is set. A message can ask for
fewer helpers, not more. One build stops at 200 helpers, in case it runs away. Three
questions can run at once. The rest wait in line.

| Agent       | Ask | Build | Lead helpers | Ask before edits |
| ----------- | --- | ----- | ------------ | ---------------- |
| Claude Code | Yes | Yes   | Yes          | Yes              |
| Grok        | Yes | Yes   | No           | Yes              |
| Codex       | No  | Yes   | No           | Not in a copy    |
| Gemini      | No  | Yes   | No           | Yes              |
| Kimi Code   | No  | No    | No           | No               |

Kimi Code is named in the list with the reason: Nagi cannot turn off its tools or
pass on its questions yet.

Every change to a run is one numbered event. The core changes the saved run and
hands out the event under one lock, so the interface can tell which events a
freshly loaded run already contains.

Agents and previews belong to a Windows job object, so they end with Nagi even
if it crashes. Nothing is run again on restart: an interrupted run is marked and
its copy kept for you to review.

## Scheduled tasks

`agent/timed.rs` keeps builds that start at a time: once, on days of the week, or every so
often. A thread looks at the clock every ten seconds. A task that is due is first moved on to
its next time, so that it can't start twice, and then goes into the queue of a conversation
with everything chosen for it. From there on it is a build like any other, with the same
limit of builds at once and the same requests. Times that passed while Nagi was closed or the
computer slept become one offer. While the last build of a task is still at work, the next
time is left out.

Before one starts, `agent/limits.rs` asks the provider's own program how much of the plan is
used. If a limit is used up, the task waits until it starts anew. What can't be found out
holds nothing back.

## Tools for builds

`agent/tools.rs` keeps the tool servers (MCP) that the person adds, with their values sealed.
`Tools::of` says which ones a build gets. Each agent is given them in its own way, always over
its input: Claude Code by a control request before the first message, Codex in the
configuration of the thread, Grok and Gemini when a session opens. A resting process is used
again only while its servers are still the same. One that does not start becomes a failed step,
and the build goes on. `agent/handshake.rs` is the test in Settings: it greets a server and
lists its tools, over a program's input or over HTTP, and uses none.

`agent/found.rs` looks at what the agents have already: tool servers, skills and commands. It
asks each program where that needs no model, and reads its file of settings otherwise. The
message box offers the skills after "$" and Claude Code's own commands after "/". Nagi adds a
line for Claude Code that names the chosen skills, because it knows no sign for them inside a
text. Codex reads "$" itself.

The switch for speed in the model sheet is there where a model's own list has a faster way that
counts against the plan. That is so for Codex. Claude Code's fast mode is always paid for by
itself, so Nagi does not offer it.

## Usage

Settings, Usage shows two things that are never mixed. The limits are what each assistant's own
program says about its plan, read by `agent/limits.rs` without a sign-in of Nagi's own and
without calling a model. The counts come from the saved runs (`agent/usage.rs`): messages,
tokens and time by day, model and project. Runs in a copied conversation and those brought over
from another program are left out. Where a provider reports nothing, the page says so.

## Tab groups and volume

A group is a row in `tab_groups` with a name, a colour, and whether it is folded, and a tab
names its group in `tabs.group_id`. Its tabs always stand together. `reorder.ts` works out
every arrangement without touching the page, and the core stores order and groups in one
step (`tab_reorder`). A pinned tab is in no group, and a group without tabs is gone.

`browser/sound.rs` keeps the volume of each tab. Silence is WebView2's own mute. Anything
between is done in the page by `browser/volume.js`, which scales media elements and stands
before the speakers of Web Audio, while the page still reads the volume it set itself. Sound
from Web Audio that began before the script came cannot be reached, so Nagi says so and
offers to reload.

## Tabs that sleep

A hidden tab is suspended after the time set in Settings, 30 minutes by default.
At twice that time its page is closed to free memory, and loads again at the
same scroll position when you return. A page playing media is not suspended. A page
with typed text, embedded frames, back and forward history or a project preview
is suspended but never closed.

## Notebooks

The Bag lists a project's notebooks. Each holds ordered Markdown pages.
`notes/bag.rs` saves pins, order and archive state. Moving a notebook moves its pages
and linked research to the chosen project. Copying gives the new pages and sources
their own ids and rewrites links within the copy.

Keeping a passage from a web page or choosing **Save to notebook** on a
reply creates or appends to a page and stores its cited sources as `[^id]`
records alongside the text.

A sticky note (`src/features/sticky`, `notes/sticky.rs`) is a page too, in a notebook of its
project that no list of notebooks shows, so search, links, backup and export hold for it.
Its first line is the title. The floating note and the wall in Research write to the same
store, and the first words make the page. A window has one floating note at a time.

## Research

A research project has a title, a question, sources, highlights, a notebook and
a conversation. The last two are ordinary ones: deleting the research leaves
them where they are, and deleting either leaves the research.

A source keeps the text as it was read, in the same blocks a page is read into,
apart from the list so that listing never loads it. Highlights name a block and
offsets in it. When a source is read again, each highlight moves to where its
words are now. One whose words are gone keeps them and says so.

The home of Research starts from a question. What goes along with it is read when
it is added, kept with the unsent question (`research_draft`), and shown exactly
as it will be sent. Asking makes the research, takes those texts in as its
sources, begins its conversation and sends the question as an ordinary message.
If any part of that fails before the message, what was made is taken back and the
question stays in its field. The assistant has no tools there, so it answers from
what was added. A question without sources is looked up instead, as described under
Handing on, and so is one that asks for a research in words. **Search the web** shows
which it will be, and changes it.

The assistant names a research. A plan has a title and a `Cover:` line with a colour and
a symbol from the lists. When nothing is looked up, the first message asks for the same in
a last line, `<!-- cover: … -->`, that is taken off before the answer is shown
(`conversation/cover-line.ts`). Only a title that Nagi made from the question is replaced,
and only a cover nobody changed (`research/naming.ts`).

The pictures of notebooks on the home come from one command,
`notebook_previews`, which reads the first characters of the page changed last in
each notebook and nothing else.

Chosen sources go into a message as ordinary attachments, so the same limits,
labels and preview apply. When they do not all fit, long ones are shortened to
their first part and the notice says which. A file or a notebook page has no web
address, so its citation is `nagi:source/<id>`. That address opens the kept text
in Nagi and is never sent to an assistant.

A picture on a cover is made small in the interface and stored as a file under
a name of Nagi's own. The place it came from is not kept.

## Dictation

One microphone button (`src/features/dictation`) serves the composer of every place and the
question on Research's home. `session.ts` holds the one session there can be. The interface
opens the microphone, an audio worklet turns it into 16 kHz samples, and `audio.ts` cuts them
into phrases at pauses, eight seconds at most. Each phrase goes to `dictation_text`, in order.
Words are put in at the caret once nobody is typing, as if typed, so drafts are saved as ever.

The microphone is released at once when dictation ends: by the button, Escape, sending, another
message, a closed pane, Settings, a window that cannot be seen, or two minutes. Words that were
still being recognised are kept when the person stopped, and dropped when the message changed.

In the core, `src-tauri/src/dictation` runs whisper.cpp through `whisper-rs` on at most four
threads of a worker. The model (Whisper Base, multilingual, quantised) is fetched from a fixed
revision, checked against a digest in the code before it is kept and each time it is loaded, and
leaves memory a minute after the last words. `.cargo/config.toml` sets how whisper.cpp is
compiled: for any processor with AVX2, and with optimisation, which the `cmake` crate would
otherwise drop. A processor without AVX2 is told so instead of crashing.

## Mist, for ads and trackers

Mist blocks ads and trackers in Nagi's own core (`src-tauri/src/shield/`), with
Brave's `adblock` crate. A small MIT list ships with the program. Fuller lists
are fetched later from their official addresses. The page's own main document
is never blocked. The address field shows a quiet shield with the count for
this page, and a press opens the report (`MistReport.tsx`).

Requests are only half of it. For each page `engine.rs` also makes scripts that
WebView2 runs before the page's own: the hiding rules as a style sheet, rules that
CSS cannot say (`page.js` finds those elements and watches for new ones), and
uBlock Origin's scriptlets, which take the ads out of what a player such as
YouTube's is told. Frames of other sites get scripts of their own.
`helpers.rs` reads the scriptlets and stand-in resources from one pinned
uBlock Origin release. They are GPL, so they are fetched to the person's computer
and never shipped. `lists.rs` keeps the lists, and `engine-2.bin` the finished
rules, so a start reads them in about a tenth of a second.

`shield/tally.rs` keeps the numbers. A page's own list is in memory and goes with
the page. Requests are blocked on the page's thread, which must not wait for the
database, so the counts gather in memory and are written a few seconds later, or
as Nagi closes. `shield_days` has a row for each day and tracker of the last
thirty days, and never the page. Ads that a site serves from its own domain are
counted without a name, because that name would be the site's.

## Dangerous sites

WebView2 environments that share a user-data folder must be created with
identical `AdditionalBrowserArguments`, or Windows rejects later views with
`0x8007139F`. `privacy.smartScreen` is off by default; when off, Nagi leaves
wry's default browser arguments (`msSmartScreenProtection` disabled) untouched.
When turned on (takes effect after a restart), `PrefsState` freezes the
`data/pages` browser arguments once at startup (`prefs::browser_args`), and
every view in that folder (`pages-profile`, `tab-*`, `lookup-*`, `app-*` and
`passwords`) passes the same arguments and sets
`ICoreWebView2Settings8::IsReputationCheckingRequired` to `true`, while the
`ui` webview keeps SmartScreen off in `data/ui`.

Because WebView2 also reports `IsSuccess = false` and `WebErrorStatus = UNKNOWN`
for ordinary HTTP 4xx/5xx pages (and `IsErrorPage = true` for empty 404/500 and
engine errors such as `ERR_UNSAFE_PORT`), `Course` in `browser/native.rs` only
probes for a SmartScreen warning when SmartScreen was active at startup,
`IsErrorPage` is true, `HttpStatusCode` is `0`, and `WebErrorStatus` is
`UNKNOWN` or `OPERATION_CANCELED`. The tab is marked unsafe only on positive,
language-independent proof inside the unforgeable `chrome-error://chromewebdata/`
interstitial document (`#SmartScreenOutro`, `#moreInformationDropdownLink` +
`#closePageButton`, or `loadTimeData.data_.smartScreenPageTitle`); any other
result falls back to a normal page. Confirmed warning pages stay interactive
(including **Close page** via `WindowCloseRequested`), show `Unsafe` in the
address field without a padlock or bookmark action, stay out of history
(rolling back post-commit interstitial entries via `history::undo_visit`), and
are refused by `browser_read` and the page context menu.

## New versions

`update.rs` uses Tauri's updater with `latest.json` from the newest GitHub
release. The public half of the signing key is in `tauri.conf.json`. A release is
built with `src-tauri/tauri.release.json`, which signs the installer with the
private half; ordinary builds and CI have no key and need none. Before the
installer runs, the interface saves everything and the core closes its agents,
pages and database as on a normal exit. A copy with its own data folder
(`NAGI_DATA_DIR`) never asks, so a test cannot replace the installed program.

A release carries two installers. The plain one of Tauri has the version in its name;
`latest.json` points to it, and updates use it. `nagi-setup.exe` is what people download,
and the website's button always finds it.

## The installer

`setup/` is `nagi-setup.exe`: a small program of its own that needs neither WebView2 nor
Visual C++. It carries the plain installer whole, runs it without a window (`/S`) and
watches the size of the file being written, so there is one way of installing and not two.
Given any argument, it only passes that on. When it is done it opens Nagi and fades once
Nagi's window is there. Nagi then shows its welcome, because a new profile has none behind
it.

The sea is `src/sea.hlsl`, after the website's shader, painted by Direct3D. The colours in
`src/colours.rs` are written by `node setup/art/colours.mjs` from the app's own sky and end
in the dawn that the welcome opens with. Under each painted button lies a real one of
Windows, too faint to see, for the keyboard and for screen readers. `tests/setup/install.ps1`
presses it that way.

## The first start

`features/welcome/` is shown until `welcomed` is set, which a profile with projects from
before counts as. `bring.rs` finds other browsers by their profiles and copies bookmarks and
history out of a private copy of their files. It never opens their passwords or cookies.
`passwords.rs` fetches the chosen manager's extension from the Chrome Web Store, checks the
store's signature and the extension's id (`passwords/crx.rs`), and loads it into the
WebView2 profile of the tabs. No other extension can be added.

`bring/t3.rs` brings threads over from T3 Code, during first start or from **Settings**, **General**. T3 Code may be
running, so its database is opened read-only and in place, and with nothing written beside it
when T3 Code is closed. Names of tables or columns that it does not know end it with a
sentence, before anything is saved. A message and its answer become one finished run in mode
`ask`, which never claims a change in the project. `threads.brought_from` keeps the same thread
from coming twice. With the Build service, chosen projects are marked trusted and imported into
Build via `t3/older.rs` so you can carry on with them; without the service, new projects stay
untrusted until you allow them.

## The website

`site/` is <https://suzu-titor.github.io/nagi/>, built with `pnpm build:site` and published
by GitHub Actions when `main` changes. It imports the app's own sky code, fonts and
pictures, so it changes with them. Only the sea (`site/shader.ts`) is its own. It loads
nothing from other addresses and counts nobody.

## Storage

Nagi's data folder (`%LOCALAPPDATA%\app.nagi.desktop`, or `NAGI_DATA_DIR`) is also the folder
of the first user, just as it was before there were others. Everybody else has `users/<id>/`
in it with the same contents: the database, the `ui` and `pages` profiles of WebView2, the
extensions of a password manager, filter lists, lists and pictures of the start screen, covers,
samples and agents' copies. `users.rs` picks the folder before anything is opened, and every
other part takes its path from there. Shared by all are the program and its updates, the
registration as a browser, the speech model of dictation, and what assistants keep themselves.

`users.json` lists the users and who was here last. An id is a UUID made by Nagi; a name never
becomes a path. At a start the list is made to agree with the folders. When it is damaged, names
come from `users.json.backup`, and a folder that neither knows is listed as recovered, so nobody
is lost and the interface says what happened. `users.lock` is held while Nagi runs, so two
copies never work on one data folder.

A switch saves as closing does, but stays when anything could not be saved, and asks first when
an agent, a research or a download is at work. Then Nagi closes and starts again. Two
environment variables tell the new process whom it is for and which links nobody has opened yet,
so a link from another program reaches the user who is open, or the one who is about to be.
Deleting moves a user's folder to the Recycle Bin. Restored there, it is found at the next start.

Uninstalling leaves the data folder, unless "Delete the application data" is chosen in the
uninstaller, which removes it with every user in it. For a backup, copy the whole folder while
Nagi is closed.

Nagi keeps each user's projects, tabs, notebooks and native conversations in SQLite.
The Build service keeps separate data in the user's folder. The SQLite schema version
counts entries in `store::MIGRATIONS`, even where file numbers skip. Before upgrading
an existing database, Nagi saves a sibling `.backup` and applies all pending migrations
in one transaction. A newer schema is refused. If SQLite reports corruption, Nagi
sets the damaged files aside and restores a healthy backup if available. Otherwise
it starts empty. The backup can predate recent work and excludes project files.

Set `NAGI_DATA_DIR` to run against a different folder. Tests and
`scripts/measure.ps1` always do.

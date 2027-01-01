# Security

Nagi puts untrusted web pages next to your files, a terminal and a coding
agent. This page says what keeps them apart, and what does not.

## What Nagi protects

- **Web pages cannot call native commands.** Only the interface webview has a
  Tauri capability, and the core checks the caller again before every command.
  The interface webview has a content security policy, and tabs may open only
  `http` or `https` addresses, never `javascript:` or Nagi's own hosts. A page
  cannot show Nagi's window in a frame.
- **Apps in the side rail are web pages too.** An app's page (`app-*`), its own
  window (`appwindow-*`) and the small windows sites open for signing in
  (`signin-*`) hold no capability and follow the tabs' address rules. They share
  the tabs' profile, so signing in to a site in one signs you in to it in the
  other. The assistant does not read them. An app shows notifications only when
  its switch is on, and only for its own site. In an app's own window, camera and
  microphone requests are asked by WebView2, not by Nagi, and choices saved in
  Nagi are not used there.
- **Incognito windows share nothing with the others.** Their pages run in WebView2's private
  mode, in a browser process and a data folder of their own, which all incognito windows share
  and which is deleted with the last one, or at the next start after a crash. Before a page
  opens, the core checks that WebView2 really made the profile private, and opens nothing if
  not. These pages are never in the database, the saved session, the history, Mist's report or
  the list of downloads. The core lets an incognito window act only on its own pages, and no
  other window on them. What a private page opens becomes a tab beside it. There is no assistant
  there, notifications are refused because Windows would keep them, and links to other programs
  do nothing. Windows, other programs you run and the sites you visit are outside of this.
- **Dictation stays on this PC.** Nagi's own interface may use the microphone, and only after
  you press the button or its shortcut. The core allows it for that one webview and its own
  address, and nothing is remembered. Tabs and apps have another profile and ask as before. The
  sound is recognised in memory and never written to disk or sent. The text is part of your
  draft like anything you type. The model is the only download: after you agree, from one fixed
  address at Hugging Face, without cookies, and it is used only if its SHA-256 is the one in the
  code. A model is data, but whisper.cpp is C++ code that reads it, inside Nagi's process.
- **Pages are read only when you ask.** A message about "this page" reads the page
  beside it. For any other question in Ask, Nagi looks on your PC whether the question
  uses the words of the page beside it. If it does, the page goes along and the line
  above the message box says so. If not, nothing of the page is sent or kept. If you choose to add pages to every question, for all sites or one,
  the page beside the conversation is read as you write. Banks, mail, messages,
  health and sign-in pages stay out of that unless you choose them, but Nagi knows
  them only by their address, so check the line above the message box, which shows
  what goes along before you send. A site you turn off is refused by the core too.
  The core runs one script in an isolated DevTools world, takes visible text from
  the tab, and leaves out form fields, passwords, frames and most hidden text. A page can still slip in words you do not see, so look at what
  will be sent when it matters. It removes credentials and known secret parameters from the address,
  and wraps attached text in `NAGI_UNTRUSTED_REFERENCE` fences. Reading a page
  does not send it anywhere.
- **Looking things up is done by Nagi, without your sign-ins.** When you start a research
  that searches the web, an assistant without tools suggests the searches, and Nagi sends
  those words to the search engine you chose in Settings, or to DuckDuckGo when that one
  shows nothing. You see each search. Nagi then opens the pages it found in private views
  that have no cookies and no sign-ins and refuse local addresses, and sends their text
  to the assistant you chose. The assistant is told to leave private details out of the
  searches, but it is a model and can get that wrong, so do not start a research from a
  page or conversation whose subject has to stay with you. Sites you turned off are not read.
- **Turning a tab down adds a script to its pages.** WebView2 can mute a tab but has no
  volume for one, so once you move a tab's volume, Nagi puts `browser/volume.js` into that
  tab's pages and frames. It lowers what they play, holds nothing but that number, and
  sends nothing back. A page could work around it, which would only make it louder. Tabs
  you never turned down have no such script.
- **PDFs are parsed apart.** A second copy of Nagi with no window, no data and a
  limit on time and memory reads the file, so a broken one cannot take Nagi down.
  That copy still runs with your own rights.
- **Asking has no tools.** A question about a page goes to Claude Code or Grok
  with its tools turned off, and Nagi stops it unless its first line confirms
  that. Grok keeps one tool that only writes a list for itself. Grok would also
  attach any file named after an `@`, so Nagi puts an invisible mark behind each
  `@` in what it gets. Codex cannot answer questions here. Instructions hidden in a page cannot run a command, open a
  file, hand out work or give permission.
- **Nagi searches, not the assistant.** A reply can only name words to search for. Nagi
  asks your search engine, reads at most four of the pages it listed, in private views
  without your sign-ins, and sends the question again with them as untrusted text. An
  address that a page or a reply names is never opened. Searches with an e-mail address,
  a key or a long number in them are dropped, and the conversation shows the others.
  Settings can turn this off.
- **Modes and projects share a browser profile.** They share cookies and sign-ins within
  one Nagi user. A project's Bag lists its own notebooks. Moving a notebook can also move
  the research and conversations linked to it. Copying creates separate pages and sources.
  Switching projects leaves background work running.
- **Nagi checks project paths.** Its static preview listens on loopback, checks the host,
  refuses hidden files and resolves junctions. A terminal or agent can reach outside the
  project with your Windows permissions.
- **Adding a folder in Build trusts it in Nagi.** This also applies to an existing project
  you add there. Only choose folders whose code you trust. A folder opened through Nagi
  can stay untrusted. The sample starts trusted. Ask works without trust.

### Earlier Build

The following controls describe the earlier Build when the T3 Code service is off.

- **Where a build works is your choice, in a trusted project.** The default is
  the project folder, with a checkpoint before every message so the folder can
  be put back. A worktree is a folder of its own on a branch. Nagi's copy is
  still there: each such run gets its own Git worktree, and your files change
  only when you add the result. A build handed over from Browse or Research
  starts in the copy, because it can carry words of a web page. New files that
  look like secrets, such as `.env`, and large files are left out of copies and
  checkpoints, and Nagi says so. Checkpoints never move your index, stash or
  HEAD. Restore is refused while another conversation works in the same folder.
- **You see what is sent.** A provider receives your message, the items shown
  above it and the earlier messages named there. You can read the exact text and
  remove any part. Nagi never adds other tabs, cookies or notes. When you change
  the provider, it gets the earlier part of the conversation only after you agree.
- **Agents ask first.** Claude Code, Codex, Grok and Gemini ask before they run a command, and
  before each change to a file if you choose **Ask for everything**. The request shows
  everything the agent asks for, spells out invisible characters, and is refused when
  it is too long to read. In a copy Codex cannot ask, so it is off there while edits need
  permission. In the project folder and in worktrees, what you always allow in the
  agent's own settings counts there too, as it does in your terminal.
- **Autopilot is your choice, each time or in Settings.** With **Full autopilot** a build's
  commands run without asking. The core decides what waits, never the agent, a page or
  a project. An answer in the corner of the window is locked for half a second, so a
  click meant for the page is not taken for a yes. In a copy, changes wait for
  your review. In the project folder or a worktree, the checkpoint is what lets
  you take a message back.
- **Files that agents obey are asked about.** A change to `.claude`, `.codex`, `.gemini`,
  `.agents`, `.grok`, `.vscode`, `.husky` or `.mcp.json` waits for you, except on autopilot.
- **Rights belong to a message, not to a place.** A conversation from Browse or
  Research stays in Ask when you open it in Build. Only choosing Build for a
  message lets it change files, in a trusted project. A handoff starts in a
  copy. The core checks
  this for every run. A copied conversation takes its messages along and nothing
  else: no permission you gave, no undecided changes, no work that is under way.
- **Helpers get no more than their lead.** Work that an agent hands over runs in a
  copy of its own. A helper asks you for permission itself, and cannot hand work
  on. A single yes to the lead does not carry over. The choice of what waits does:
  it counts for a build and all of its helpers.
- **Nothing starts by itself that you did not schedule.** Closing or restarting Nagi never
  sends a message or repeats a command. A scheduled task is written by you alone: no page,
  answer or agent can make or change one. It starts only while Nagi is open, in a trusted
  project, asks for permission as any build does, and a time that was missed is only offered.
- **Tool servers are yours alone, and only for builds.** Only you add one, in Settings, and
  adding or testing one runs the command you wrote. A build gets those that are on for its
  project when it works in the project folder or a worktree. A question, a page, a helper and
  a build in Nagi's copy never get any. Nagi has the agent ask before it uses one of their
  tools, by the same rules as for a command. The values of variables and headers are sealed
  with Windows' data protection for your account. The interface learns their names alone, and
  an agent gets them through its input, not in its arguments or a file. Addresses must use
  https, except on this computer, and a value does not go along when you change to another
  address. Nagi reads the set-up of your agents to show what is there, without arguments,
  addresses in full or values, and never writes to it.
- **Agents and previews end with Nagi.** Windows stops them even if Nagi is
  killed. A terminal's programs are closed when Nagi exits normally.
### Other features

- **Notices name the conversation.** While Nagi is behind other windows, a notice
  that a conversation has finished goes through Windows, which shows its title and
  may keep it in the notification centre. The interface webview may show
  notifications for this and is given no other permission by it. The switch is in
  Settings, AI and agents.
- **Zoom names sites.** The sizes you choose are stored with the site's address on
  this computer, also while history is off. Clearing the history clears them.
- **Themes hold no code.** A theme file is checked field by field and can only set
  names and colours. It cannot hold CSS, an address or a script.
- **No telemetry.** Nagi has no accounts and no analytics. Suggestions as you
  type come from your own history and are not sent anywhere.
- **Optional warnings for known phishing and malware sites.** Microsoft
  Defender SmartScreen is off by default so Nagi does not send visited
  addresses anywhere without your choice. If you turn on **Warn about dangerous
  sites and downloads** in **Settings**, **Privacy and security**, **Dangerous
  sites** (takes effect after a restart), tabs, apps in the side rail and
  research lookups use WebView2's SmartScreen check, sending visited addresses
  and downloads to Microsoft. A warning page stays interactive so you can go
  back, read more, close the tab or continue at your own risk; until you
  continue, it is not kept in history and Nagi refuses to read its text for an
  assistant or Notebook. When WebView2 interrupts a download as unsafe, Nagi
  says so in the window and in Downloads.
- **Mist blocks ads and trackers in Nagi itself.** The engine is Brave's
  `adblock` crate. A small list written for Nagi ships with the program, so the
  first start still blocks when there is no network. Fuller lists are fetched
  later from their official addresses, at most once a day, or when you choose
  Update now, and never while Mist is off:
  - EasyList and EasyPrivacy from `easylist.to`
  - uBlock Origin's own filters from `ublockorigin.github.io`
  - Peter Lowe's list from `pgl.yoyo.org`
  - Lists for the languages on your list in Windows, such as Liste AR for
    Arabic, from `easylist-downloads.adblockplus.org`. Which lists are asked for
    tells that host which languages you read
  - uBlock Origin's helper scripts from one fixed release on `github.com`, which
    sends on to `release-assets.githubusercontent.com`. They are fetched once

  Those requests carry no cookies, no page address, and nothing else about you
  or the pages you open. Nagi asks only those hosts.

  Many ads, YouTube's among them, are only stopped by a script that runs in the
  page before the page's own. Lists can name such a script but never bring one.
  The scripts come out of the one release above, whose checksum is part of
  Nagi's code and is checked every time they are read. The more powerful of them
  answer to uBlock Origin's own lists alone. They run in the page like any of
  its scripts, with no way to Nagi's commands. Rules that you write yourself
  cannot use them either. Sign-in
  pages of Google, Microsoft and Apple, and payment pages of PayPal and
  Stripe, stay open. The report under the shield is made from counts by day and
  tracker, kept for thirty days on this computer without the pages they came
  from. They go when history of the same days is cleared.
- **New versions come from GitHub and carry Nagi's signature.** Once a day, or
  when you choose Check now, Nagi asks `github.com` for the file that names the
  newest release (`update.rs`). GitHub sees your address and that Nagi asked,
  and nothing about your work. Nothing is downloaded until you choose to
  update. The installer runs only if it is signed with Nagi's own key for
  exactly the version it claims to be, so neither a changed file nor an old one
  under a new number is accepted. You can turn the daily question off.
- **Bringing things over stays on the computer.** When you choose it, Nagi reads the
  bookmarks and history of the browsers you ticked, from copies of their files that
  it deletes again. It does not read their passwords, cookies or open tabs, and
  nothing of it is sent anywhere. From T3 Code it reads the projects, threads and
  messages, in a database that it opens for reading only, and never the tables or
  files with logins, keys and sessions. No agent starts. With the Build service,
  the projects whose threads you choose to bring over are marked trusted in Nagi
  so you can carry on in Build; without the service, new folders stay untrusted
  until you allow them.
- **A password manager comes from the Chrome Web Store, and only the one you
  choose.** Nagi asks `clients2.google.com` for Bitwarden, 1Password or Proton Pass,
  and once a day whether there is a newer one. Google sees your address and which one it is.
  The package must carry the signature of that very extension, or it is thrown away.
  The extension then runs in the pages you open with the rights it has in any other
  browser, and talks to its own maker. It cannot reach Nagi's commands or your projects.
  Its page opens in a sheet of the window, but as a page of its own: it shares nothing with
  the interface around it, and links in it open in a tab.
- **A calendar is connected by its private address, and only read.** Whoever has that
  address can read the calendar, so Nagi keeps it, and what it fetched, sealed with
  Windows' data protection for your account and never shows it again. When you choose
  **Connect Google Calendar**, Nagi opens Google's own settings in a tab and looks for the
  address of the calendar you pick there, in that tab and only while the notice says so. If
  Google hides it, Nagi takes it from the clipboard after you press Google's copy button, and
  looks at nothing in the clipboard that is not such an address. It never sees your password
  and asks for no access to your Google account. Requests go to https addresses only.
- **Weather and the start screen's sky** ask Open-Meteo only when you choose a
  place: place search sends the name you type, and the forecast request sends
  those coordinates, your chosen units, `timezone=auto`, and requests current
  temperature, apparent temperature, humidity, wind speed, weather code,
  day/night flag, and five days of daily highs, lows and weather codes. Nagi
  never asks Windows or an IP address where you are.

**Research for agents.** The socket behind `--research-bridge` listens on this computer only and
wants a token that is made at each start and handed on in the environment of the agents' program. A
web page cannot know it, and a request without it gets no reply. An agent reaches the web through it
only as a search and as pages read without any sign-in. Its question becomes a web search, so an
agent could put words of the project in it, as it could with any command that reaches the network.

### Build service

Nagi starts its patched copy of T3 Code on `127.0.0.1`. Other programs on this PC can
connect to the port. The service checks the host, origin when present and fetch metadata.
These checks help separate websites from Build. They do not identify a local program.

Nagi passes the bootstrap token to the child over standard input and to its dedicated
Build view in a URL fragment. The fragment stays out of HTTP requests but is visible
to scripts in that view. Treat its full address as private. The native service secret
travels through the child environment. The Build view has its own browser profile
and no Tauri capability. The core handles requests to change layouts or show a
conversation's static preview.

New Build conversations default to full access. You can choose less. Sending a Build
handoff from Browse or Research starts with `edits` permissions, so the agent may change
files in its own project (with file undo) and asks before running commands or searching
the web. Page text and notes go in reference attachments, separate from your request.
Review the contents and destination before sending. Switching layouts alone sends nothing.
An agent can still misinterpret untrusted material. Undo may leave conflicts for you to
resolve. Keep your own backups.

## What Nagi does not protect against

- By default, Nagi does not ask Microsoft SmartScreen about the pages you open,
  so without turning **Dangerous sites** on in **Settings**, **Privacy and
  security**, it has no warning page for known phishing sites. Even with it on,
  SmartScreen and the filter lists catch known harmful sites, not new or
  unknown ones. Check the address before you type a password.
- Nagi saves programs you download without asking whether to keep them. It never
  opens them by itself, and marks them as from the web, so Windows checks them
  when you do. With **Dangerous sites** on, a file SmartScreen has not cleared
  20 seconds after it arrived is stopped and removed.
- A trusted project's code, terminal and preview command run as you, with your
  permissions. Trust is not a sandbox.
- In the earlier Build, on **Full autopilot** every command of a build runs as you, unseen, and can reach
  outside the copy, use the network and read what you can read. A page or a file with
  instructions in it could mislead such a build. Use it for work you trust.
- In the earlier Build, if you allow a Claude Code command, it runs as you and can reach outside the
  copy. Read each command before you allow it. In a copy Codex never asks: it runs
  commands in a sandbox of its own, which Nagi does not control.
- Grok follows your own Grok settings. A command you chose to always allow there
  runs without asking here. Nagi stops a build whose edits were not asked for,
  but only after the first one, if it was outside the folder, in a copy, or if you
  asked to approve edits. The same goes for Gemini in the project folder or a worktree. Grok also keeps its own record
  of each session in your Windows profile.
- Text on a page can still mislead a reply, or an agent that you give it to.
  Attachments are marked as reference material, which lowers the risk without
  removing it. Check the sources, and read each command.
- Your notes, conversations and session are stored unencrypted in your Windows profile.
- Users of Nagi are kept apart, not locked. Each has an own folder with an own database and own
  cookies and passwords, but all of it belongs to one Windows account. Whoever uses that account
  can open any user, and so can any program it runs, an agent included. For privacy between
  people, use separate Windows accounts. Claude Code, Codex and the others keep one sign-in for
  the Windows account, whoever is open in Nagi. Pages cannot see or change users: the one command
  for it is refused outside the trusted interface, takes only ids that Nagi made, and does not
  follow links in the file system.
- Agents send what you give them, and project files they read, to their own
  provider under your account with that provider.

## Report a problem

Please use GitHub's private vulnerability reporting for this repository rather
than a public issue.

# Security

Nagi puts untrusted web pages next to your files, a terminal and a coding
agent. This page says what keeps them apart, and what does not.

## What Nagi protects

- **Web pages cannot call native commands.** Only the interface webview has a
  Tauri capability, and the core checks the caller again before every command.
- **Pages cannot push content into your notebook.** The core reads a selection
  only when you choose to keep it, limits its size, and removes credentials and
  known secret parameters from its address.
- **Files stay inside the project.** Paths are resolved through symlinks and
  junctions first. Git's internal folder is off limits.
- **New projects cannot run code.** The terminal, preview, Git and agents stay
  off until you trust a project.
- **Agents edit a copy.** Each run gets its own Git worktree. Your files change
  only when you add the result. New files that look like secrets, such as `.env`,
  are left out of the copy. Files you have added to Git are not checked.
- **You see what is sent.** An agent receives your message and the items shown
  above it: notes you attached, and your last request with its reply. You can
  read the exact text and remove any item. Nagi never adds tabs, cookies or
  other notes.
- **Agents and previews end with Nagi.** Windows stops them even if Nagi is
  killed. A terminal's programs are closed when Nagi exits normally.
- **No telemetry.** Nagi has no accounts and no analytics.

## What Nagi does not protect against

- A trusted project's code, terminal and preview command run as you, with your
  permissions. Trust is not a sandbox.
- If you allow an agent's command, it runs as you and can reach outside the
  copy. Read each command before you allow it.
- Text in an attachment can try to mislead an agent. Attachments are marked as
  reference material, which lowers the risk without removing it.
- Your notes and session are stored unencrypted in your Windows profile.
- Agents send what you give them, and project files they read, to their own
  provider under your account with that provider.

## Report a problem

Please use GitHub's private vulnerability reporting for this repository rather
than a public issue.

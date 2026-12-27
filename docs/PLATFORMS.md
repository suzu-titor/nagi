# Platforms

Nagi is a Windows 11 app first. The same tree also builds and starts on Linux
(x86_64, Ubuntu) and macOS (arm64) as a first preview. Pages there use the
system web view: WebKitGTK on Linux, WKWebView on macOS. The Chromium edition
will later give both systems the full browser.

Windows behaviour is unchanged.

## What works

|                                        | Windows        | Linux          | macOS          |
| -------------------------------------- | -------------- | -------------- | -------------- |
| Interface, welcome, greeting, settings | yes            | yes            | yes            |
| Browse, Research, Build                | yes            | yes            | first preview  |
| Pages in their own web view            | WebView2       | WebKitGTK      | WKWebView      |
| Reading a page in an isolated world    | yes            | yes            | yes            |
| Terminal, git, project files           | yes            | yes            | yes            |
| Assistants' CLIs, found on PATH        | yes            | yes            | yes            |
| Process children ending together       | job objects    | process groups | process groups |
| Downloads                              | yes            | yes            | yes            |
| Open a download, show it in its folder | yes            | yes            | yes            |
| Move a user folder to the trash        | Recycle Bin    | trash          | Finder         |
| Title bar                              | Nagi's buttons | Nagi's buttons | traffic lights |
| Shortcuts                              | Ctrl           | Ctrl           | Cmd            |
| Bring bookmarks from other browsers    | yes            | yes            | yes            |
| Weather and the new-tab clock          | yes            | yes            | yes            |

A desktop start often has a shorter PATH than a login shell. On Linux and
macOS Nagi asks the login shell, and also looks in `~/.local/bin`,
`~/.cargo/bin` and Homebrew.

## What is absent on Linux and macOS

These stay Windows-only, and the interface does not show them elsewhere:

- Mist, the built-in ad and tracker blocker. The engine can compile the lists,
  but WebKitGTK and WKWebView do not yet take those rules.
- Incognito windows, the list of earlier pages under Back, printing and saving
  a page, going on past a certificate, and links to other programs.
- Connecting a calendar on the new tab page, whose private address needs a safe
  place to be kept in.
- Password managers as extensions, and Nagi keeping passwords.
- Dangerous-site warnings (SmartScreen).
- Making Nagi the default browser.
- Site permission prompts of the Windows kind.
- The Windows-only crash recovery of the interface webview.
- View transitions when a screen changes. WebKitGTK can crash in one, so the
  change is applied at once.

macOS uses the system's traffic lights. Nagi leaves room for them and hides
its own caption buttons.

Linux draws its own caption buttons, as on Windows.

## Build

Need Node 24, pnpm, and a current stable Rust.

### Linux

On Ubuntu:

```
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libxdo-dev patchelf \
  cmake clang libclang-dev
pnpm install --frozen-lockfile
pnpm build
```

Packages land in `src-tauri/target/release/bundle/deb` and
`src-tauri/target/release/bundle/appimage`.

### macOS

```
pnpm install --frozen-lockfile
pnpm build
```

The app and an unsigned disk image land in
`src-tauri/target/release/bundle/macos` and
`src-tauri/target/release/bundle/dmg`.

### Checks

```
pnpm lint
pnpm typecheck
pnpm test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

Pushes to `ports` run `.github/workflows/ports.yml` on Ubuntu and macOS:
the checks, a start of the app, a screenshot, and the unsigned packages.

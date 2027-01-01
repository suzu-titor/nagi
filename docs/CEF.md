# Nagi on its own Chromium

Nagi is built from one code base with either WebView2 or its own Chromium through the Chromium
Embedded Framework (CEF).

- **Unified Chromium build (default)** takes Nagi's own identity (`app.nagi.desktop`, `nagi.exe`,
  `%LOCALAPPDATA%\app.nagi.desktop`, `NagiHTML`, and `latest.json`) so existing WebView2 installs
  update in place via Nagi's updater or `nagi-setup.exe`.
- **Side-by-side trial edition** (`NAGI_SIDE_BY_SIDE=1` or `--side-by-side` in `src-cef/edition.mjs`)
  builds `nagi-chromium` with its own program folder, data folder (`app.nagi.chromium`), browser
  registration (`NagiChromiumHTML`), and update manifest (`latest-chromium.json`) so it can be
  installed beside an existing Nagi without mixing.

## Updating from WebView2 and rolling back

- **Crash-safe replace (`src-cef/staging.nsh`)**: Both `nagi-setup.exe` and the updater extract the
  complete Chromium payload into `$INSTDIR.new` while the live `$INSTDIR` stays intact. Only after
  extraction succeeds and core files are verified does the installer stop Nagi, Build's `node.exe`,
  and Nagi's own `msedgewebview2.exe` processes, then swap directories atomically on NTFS.
- **First-start web profile migration (`src-tauri/src/cef/migrate.rs`)**: Runs once per user folder
  before CEF opens `<data>\chromium`, working only on copies of Nagi's own WebView2 folders
  (`pages`, `ui`, `build-view`) and leaving the originals untouched. If the machine's evergreen
  WebView2 major version is newer than the bundled CEF major version, or if source files are
  damaged, migration refuses to open them and starts a clean empty CEF profile instead. When
  versions match, DPAPI-encrypted `v10` cookies are decrypted in memory and written through CEF's
  cookie store, healthy `Local Storage`, `IndexedDB`, and password-manager extension storage are
  copied, and non-default site permissions are re-applied. Per-site zoom and popups live in
  `nagi.db` and carry over automatically.
- **Passwords & 1Password**: Password-manager extensions (Bitwarden, 1Password, Proton Pass) reload
  automatically from `<data>\extensions\` with their Chrome Web Store IDs. Under CEF, 1Password
  Desktop's native-messaging trust checks the browser binary's code signature rather than Microsoft's
  `msedgewebview2.exe`, so until the binary is signed and trusted in 1Password Desktop, the
  extension works in standalone mode. Built-in WebView2 saved passwords (`Login Data`) are left
  untouched on disk and are not imported into CEF.
- **Rolling back to WebView2**: `nagi.db` stays compatible with the last WebView2 release, and
  original `EBWebView` folders are never modified or deleted. Uninstall the Chromium build (without
  removing user data) and run the last WebView2 `nagi-setup.exe` to return to WebView2 with all
  Nagi data and original web profiles intact.

## What is different for the person

|                        | Nagi                         | Nagi Chromium                             |
| ---------------------- | ---------------------------- | ----------------------------------------- |
| Security updates       | From Windows, by itself      | Only with a new Nagi, see below           |
| H.264 and AAC          | Yes                          | Yes, in our own build of CEF              |
| Protected video        | Yes                          | No                                        |
| SmartScreen            | Yes                          | No warnings about sites or downloads      |
| Tracking prevention    | Off, basic, balanced, strict | Third-party cookies on or off             |
| Manifest V2 extensions | No                           | Yes, for as long as Chromium has the code |
| Memory with ten tabs   | 663 MB in 22 processes       | 575 MB in 19 processes                    |
| After closing          | Gone at once                 | Runs on unseen for a few seconds          |

Everything else is meant to be the same, and the desktop tests of `tests/desktop` run on both.

## How it fits together

- `src-cef/Cargo.toml` compiles `src-tauri/src/lib.rs` with the `cef` feature, against Tauri 3.
  `src-tauri/src/engine.rs` is where the two engines meet. The files in `src-tauri/src/cef` do for
  Chromium what others do for WebView2 and take their place in the tree with `cfg_attr`.
- CEF's `bootstrap.exe`, under Nagi's name, creates Chromium's sandbox, loads the library of the
  same name and calls `RunWinMain`. A normal Rust program cannot create that sandbox. Nagi ignores
  Chromium's switches on its command line, and every process of it ends at once when something asks
  for `--no-sandbox`.
- The bootstrap also moves every start into the program's own folder. What a second copy of Nagi has to
  know about the folder it was started from must come another way: the tool server of Research goes by the
  conversation that asks. A relative path given to `nagi.exe` on a command line is not found.
- The interface, web pages and Build have separate profiles inside one browser. Pages have no Tauri
  capability, and the core refuses every command that does not come from the interface.
- Freezing, pictures, page scripts and reading a selection use Chromium's DevTools messages inside
  the program. No debugging port is open. Reading a selection runs in an isolated world, beside the
  page's own scripts.
- Nagi shuts Chromium down before its process ends or starts the next Nagi, because Chromium holds
  on to the folder of its profiles until then. The windows are gone at once and the cookies are written
  down; Chromium then has five seconds, after which the process is ended. A Nagi that is opened meanwhile
  waits for it.
- Chromium looks through other programs' shell extensions on threads that Windows lets read last. On a busy
  disk such a read kept a closed Nagi alive for minutes, so `cef/once.rs` gives these threads the usual turn.
- Windows that Chromium wants to open by itself are never shown. When one was meant for a web
  address, it opens as a tab. An extension's own page, such as its welcome page, is dropped.

## What Chromium may not do by itself

Nagi promises to contact nobody but the sites a person opens, so `src-tauri/src/cef/mod.rs` turns off
Chromium's component updates, experiments, usage reports, sync, translation model, AI eligibility
check and Safe Browsing. `tests/desktop/chromium.mjs` leaves a fresh copy alone and reads its network
log. Run it for every new Chromium: each release adds services with switches of their own.

This gives up:

- Lists that Chromium refreshes between releases: revoked certificates (CRLSet), Certificate
  Transparency logs and risky file types. They are as old as the Chromium in use.
- Warnings about dangerous sites and downloads. They need a Google key that Nagi does not have.
  Downloads still carry Windows' mark of the web.
- Widevine, which Chromium fetches as a component.
- Page translation and the on-device AI models.

Extensions that other programs registered in Windows for Google Chrome are not taken in. Only what
the person adds in Nagi's settings is.

## Security updates

This is the edition's weak side. WebView2 is updated by Windows within days of a fix in Chromium,
without Nagi. Here a fix reaches people only when

1. Chromium publishes it,
2. CEF takes it into the branch in use,
3. Nagi's own CEF is built from that (many hours on a strong computer), the tests pass, and
4. a new Nagi Chromium is published and installed.

Chromium publishes security fixes about every week, often for faults that are already being used
against people. How long a fix takes today, seen on 1 January 2027: this edition is on CEF 158.0.7,
Chromium 158.0.8127.108. Chrome has already published 158.0.8127.109 and .110, and CEF
has nothing newer on that branch yet, so nobody can ship those fixes without patching
CEF's branch themselves. Then come our own build, a night on a strong computer, and the
tests, a few hours. The 156 branch ends on 4 January.

`node src-cef/behind.mjs` says where we stand. It asks Chrome's and CEF's public lists, ends with 1 when
a fix is missing, and names the CEF to take. Whoever keeps this edition runs it daily, for example as a
scheduled task, since nothing else tells them. When it says so:

1. put the CEF it names into `src-cef/versions.mjs`, and build it with the arguments below;
2. check the line for Manifest V2, run `sdk.mjs`, `setup.mjs` and `build.mjs`;
3. run the desktop tests, `chromium.mjs` and `engine-parts.mjs` first;
4. package, sign with the update key and publish. `latest-chromium.json` then offers it to everybody.

Chrome mends a branch for only a few weeks, or months on its extended channel, so about every eight weeks
the step is to a new branch, where the Rust binding and our patch have to follow. That takes days.

Whoever publishes this edition has to be ready to do those steps each time, within
days. Without that, WebView2 is the safer choice, and the edition should say so where it is offered.

## Video, and the question of a licence

The CEF that is offered for download has no H.264 and AAC. Nagi's own build has both: files and
YouTube play with them. It is made from Chromium's sources with these arguments:

```
is_official_build=true proprietary_codecs=true ffmpeg_branding=Chrome
symbol_level=0 use_thin_lto=false chrome_pgo_phase=0
```

It takes about 200 GB, Visual Studio 2022 with C++ ATL and MFC, and many hours. `chrome_pgo_phase=0`
leaves out an optimisation that Chrome itself is built with, so scripts run somewhat slower.

**Not settled, and Nagi's owner has to decide it:** both formats are covered by patents, and whoever gives
decoders to others is the one who needs the licence, also when the program is free. What is known, from
public pages read on 29 December 2026 (this is no legal advice, and only the agreements themselves count):

- **H.264**: licensed by Via LA. Its list asks nothing for the first 100,000 units a year, then $0.20 each
  up to 5 million and $0.10 beyond. The free part still takes a signed agreement and a yearly report.
  <https://www.via-la.com/licensing-2/avc-h-264/avc-h-264-license-fees>
- **AAC**: licensed by Via LA as well, for each encoder or decoder. Its list begins at $0.98 a unit, with a
  price for software on PCs that has to be asked for. No free part was found.
  <https://www.via-la.com/licensing-2/aac/>
- The ways out: sign both, or publish a build without them, in which many videos do not play.

With WebView2 the question does not come up, because Microsoft brings the decoders.

## Protected video

Netflix, Spotify, Disney+ and the like do not play here. They need Widevine, which Google gives only to
those it has an agreement with, and the big services also ask that the program itself is signed for it
(VMP). Nagi has neither. Copying the module out of Chrome, or claiming to be Chrome, would break the
licence and is not done. A page that asks for it is told truthfully that it is not there.

What is legitimately possible, in this order:

1. Use Nagi with WebView2 for such sites. It plays them, as Windows brings the licensed module.
2. Ask Google for the agreement (<https://developers.google.com/widevine>), and for signing. Small browsers
   have waited long and been turned down.
3. Show such a site with WebView2 inside this edition. `engine.rs` is the place for it: a second host beside
   CEF's, chosen for each site by the person, with a mark that says which engine draws. Sign-ins are not
   shared between the two, and Mist, keys and downloads have to be connected again. Not built.

## Manifest V2

Chromium 158 refuses Manifest V2 extensions, and no switch or policy is left that turns them on:

- Chrome disabled them everywhere in version 138 and removed the policy
  `ExtensionManifestV2Availability` with 139. See
  <https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline>.
- The handling of that policy was deleted from Chromium in June 2026
  (<https://chromium.googlesource.com/chromium/src/+/993e57a3e1af70dcad63122ef1ea98835cf8a1f2>).
- The Chrome Web Store removed the remaining Manifest V2 extensions on 31 August 2026.

Nagi's build changes one line in `extensions/browser/manifest_v2_handler.cc`: `g_allow_mv2_for_testing`
starts as `true`. uBlock Origin 1.78.2 from its official Manifest V2 release loads its lists and blocks with
that, tried with Nagi's own blocker off. The line has to be checked at every update, and it helps only until Chromium deletes the code
behind it. Nagi does not need it to block ads: that happens in its own core, with the same `shield`
module in both editions.

## Ads and trackers

Chromium asks the `shield` module before it loads anything (`PageClient::request` in the patch, from
`OnBeforeResourceLoad`), on its network thread, so the answer comes from memory. A blocked request is
cancelled, or answered with a harmless stand-in where a list asks for one. The page itself is never
blocked. The rules that hide what is left of an ad are given to DevTools before each page and each
frame.

That call arrives while Chromium waits for it. Nothing in it may ask Tauri for the page: that waits
for Chromium, and the window hangs.

## Building

`src-cef/versions.mjs` names the versions that belong together: CEF 158.0.7, Chromium 158.0.8127.108.

1. Get a CEF build of that version. Our own has the formats and the line above; one from
   `cef-builds.spotifycdn.com` works too, without them.
2. `node src-cef/sdk.mjs <CEF build> <new folder>` puts it in the shape the Rust binding wants.
   `CEF_PATH` is then that folder.
3. Put CMake and Ninja on `PATH`.
4. `node src-cef/setup.mjs` fetches `tauri-runtime-cef`, checks it and applies `src-cef/patches`.
5. `node src-cef/build.mjs` builds the interface and then the program for release, with no path of the
   computer in it. A plain `cargo build` needs `--config src-cef/build-flags.toml`, and takes the
   interface that `pnpm build:ui` left.
6. `node src-cef/package.mjs` makes the installers.

This edition cannot be released by CI as it is: GitHub's computers have neither our CEF nor the room
to build it. It has to be built on a computer that has it and signed with the update key there.

To run the desktop tests, put `nagi.dll` in a folder with CEF's files and `bootstrap.exe` renamed to
`nagi.exe`. `NAGI_EXE=<that folder>/nagi.exe pnpm test:desktop` then takes that one. The tests see from
`libcef.dll` which engine it is.

## The patch

`src-cef/patches/tauri-runtime-cef.patch` changes the published crate, and parts of it can go when
Tauri does them itself:

- Passes the bootstrap's sandbox to CEF. Without it the runtime runs every page unsandboxed on
  Windows (Tauri pull request 16860).
- Lets Chromium finish its work before it is shut down. Without it Nagi crashes about every second
  time it closes with a page open.
- Lets Nagi hear about loading, addresses, icons, popups, certificates, keys and crashes of a page,
  decide about its requests and downloads, and add its menu entries. It refuses addresses that are not
  web pages and keeps the interface's own files out of their reach.
- Keeps away windows that Chromium opens by itself.
- Tells where the inside of a window is on the screen, not in the window.
- Lets Windows page out the memory of hidden pages.

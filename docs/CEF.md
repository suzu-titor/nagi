# Nagi on its own Chromium

Nagi comes in two editions made from one code base:

- **Nagi** shows pages with WebView2, which is part of Windows. This is the product.
- **Nagi Chromium** brings its own Chromium, through the Chromium Embedded Framework (CEF). It is
  a second edition that can be installed beside the first. It has not been published.

The two never mix. The Chromium edition has its own program folder, its own data folder
(`app.nagi.chromium`), its own entry in Windows' list of browsers and its own update file
(`latest-chromium.json`), so neither can update into the other.

## What is different for the person

|                        | Nagi                         | Nagi Chromium                             |
| ---------------------- | ---------------------------- | ----------------------------------------- |
| Security updates       | From Windows, by itself      | Only with a new Nagi, see below           |
| H.264 and AAC          | Yes                          | Yes, in our own build of CEF              |
| Protected video        | Yes                          | No                                        |
| SmartScreen            | Yes                          | No warnings about sites or downloads      |
| Tracking prevention    | Off, basic, balanced, strict | Third-party cookies on or off             |
| Manifest V2 extensions | No                           | Yes, for as long as Chromium has the code |
| @@MEASURED@@           |

Everything else is meant to be the same, and the desktop tests of `tests/desktop` run on both.

## How it fits together

- `src-cef/Cargo.toml` compiles `src-tauri/src/lib.rs` with the `cef` feature, against Tauri 3.
  `src-tauri/src/engine.rs` is where the two engines meet. The files in `src-tauri/src/cef` do for
  Chromium what others do for WebView2 and take their place in the tree with `cfg_attr`.
- CEF's `bootstrap.exe`, under Nagi's name, creates Chromium's sandbox, loads the library of the
  same name and calls `RunWinMain`. A normal Rust program cannot create that sandbox. Nagi ignores
  Chromium's switches on its command line, and every process of it ends at once when something asks
  for `--no-sandbox`.
- The interface and web pages have separate profiles inside one browser. Pages have no Tauri
  capability, and the core refuses every command that does not come from the interface.
- Freezing, pictures, page scripts and reading a selection use Chromium's DevTools messages inside
  the program. No debugging port is open. Reading a selection runs in an isolated world, beside the
  page's own scripts.
- Nagi shuts Chromium down before its process ends or starts the next Nagi, because Chromium holds
  on to the folder of its profiles until then.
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
against people. Whoever publishes this edition has to be ready to do those steps each time, within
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

**Not settled:** both formats are covered by patents. Building it for oneself is one thing. Whether
giving such a build to others needs a licence, and from whom, has to be answered before this edition
is published. With WebView2 the question does not come up, because Windows brings the decoders.

Protected video (Widevine, PlayReady) does not play. It needs a signed module that its makers give
only to browsers they have an agreement with, and Nagi does not try to get around that.

## Manifest V2

Chromium 156 refuses Manifest V2 extensions, and no switch or policy is left that turns them on:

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

`src-cef/versions.mjs` names the versions that belong together: CEF 156.0.35, Chromium 156.0.8078.149.

1. Get a CEF build of that version. Our own has the formats and the line above; one from
   `cef-builds.spotifycdn.com` works too, without them.
2. `node src-cef/sdk.mjs <CEF build> <new folder>` puts it in the shape the Rust binding wants.
   `CEF_PATH` is then that folder.
3. Put CMake and Ninja on `PATH`.
4. `node src-cef/setup.mjs` fetches `tauri-runtime-cef`, checks it and applies `src-cef/patches`.
5. `pnpm build:ui`, then `node src-cef/build.mjs` for a release build with no path of the computer in
   it. A plain `cargo build` needs `--config src-cef/build-flags.toml`.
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

# Nagi on its own Chromium

An experiment, not the product. `src-tauri` with WebView2 is what Nagi ships.
`src-cef` builds the same core against Tauri 3 and the Chromium Embedded
Framework (CEF), so the two can be compared.

## How it fits together

- `src-cef/Cargo.toml` compiles `src-tauri/src/lib.rs` with the `cef` feature.
  Only `browser/native_cef.rs`, `cef.rs` and a few lines behind `cfg` differ.
- CEF's `bootstrap.exe` is copied next to the library as `nagi.exe`. It creates
  Chromium's sandbox, loads `nagi.dll` and calls `RunWinMain`. A normal Rust
  program cannot create that sandbox. Nagi ignores Chromium
  switches on its command line, and every process of it ends at once when
  something asks for `--no-sandbox`.
- The interface and web pages have separate profiles inside one browser. Pages
  have no Tauri capability, and the core refuses every command that does not
  come from the interface, as with WebView2.
- `browser/native_cef.rs` answers the same calls as `browser/native.rs`.
  Freezing, pictures and reading a selection use Chromium's DevTools messages
  inside the program. No debugging port is open.
- Reading a selection runs in an isolated world, beside the page's own scripts.

## What Chromium may not do by itself

Nagi promises to contact nobody but the sites a person opens, so `cef.rs` turns
off Chromium's component updates, experiments, usage reports, sync, translation
model, AI eligibility check and Safe Browsing. `tests/desktop/chromium.mjs`
leaves a fresh copy alone and reads its network log. Run it for every new
Chromium: each release adds services with switches of their own.

This gives up:

- Lists that Chromium refreshes between releases: revoked certificates (CRLSet),
  Certificate Transparency logs and risky file types. They are as old as the
  Chromium in use, so Nagi would have to ship them with its own updates.
- Warnings about dangerous sites and downloads. They need a Google key that the
  official CEF does not have. Downloads still carry Windows' mark of the web.
- Widevine, which Chromium fetches as a component. Protected video does not play.
- Page translation and the on-device AI models.

Extensions are off. Chromium would otherwise install those that other programs
registered in Windows for Google Chrome into Nagi's profiles.

## Manifest V2

The local CEF build is CEF 156.0.30, Chromium 156.0.8078.96. That is far past
the versions that still ran Manifest V2 extensions.

From primary sources:

- Chrome's own timeline: Manifest V2 was disabled everywhere in Chrome 138
  (24 July 2025). Chrome 138 was the last version that could turn it back on
  with `ExtensionManifestV2Availability`. That enterprise policy was removed
  with Chrome 139. See
  <https://developer.chrome.com/docs/extensions/develop/migrate/mv2-deprecation-timeline>.
- Chromium source, `extensions/browser/manifest_v2_handler.cc` on main:
  `ShouldDisableLegacyExtensions()` returns true unless the process is a
  Chromium test that sets `g_allow_mv2_for_testing`. Installation and enabling
  of affected Manifest V2 extensions are refused. The Manifest V2 handling
  code is still in the tree; it is not a user switch.
- Chromium removed the old flags and the enterprise policy after they stopped
  doing anything: handling for `ExtensionManifestV2Availability` was deleted
  in June 2026
  (<https://chromium.googlesource.com/chromium/src/+/993e57a3e1af70dcad63122ef1ea98835cf8a1f2>).
- The Chrome Web Store removed remaining Manifest V2 extensions on
  31 August 2026.

There is no supported flag or policy left in Chromium 156 that turns Manifest
V2 back on. uBlock Origin from its official Manifest V2 release was not tried
here: Nagi's CEF build turns extensions off, and Chromium would refuse a
Manifest V2 install even if they were on.

In an own build it takes one line. `ShouldDisableLegacyExtensions()` asks
`g_allow_mv2_for_testing`, which starts as `false`; starting it as `true` lets
Manifest V2 extensions install and run for as long as Chromium keeps the code
behind it. That line has to be checked at every update, and Nagi would still
have to turn extensions on. Nagi does not need it to block ads: that happens in
its own core, with the same `shield` module as the WebView2 product, which does
not depend on Manifest V2 or V3.

## Ads and trackers

The `shield` module is the blocker, and it works on CEF. Chromium asks before it
loads anything (`PageClient::request` in the patch, from
`OnBeforeResourceLoad`), on its network thread, so the answer comes from memory.
A blocked request is cancelled, or answered with a harmless stand-in where a
list asks for one. The page itself is never blocked. The rules that hide what is
left of an ad are given to DevTools before each page (`before_page`).

That call arrives while Chromium waits for it. Nothing in it may ask Tauri for
the page: that waits for Chromium, and the window hangs.

`tests/desktop/shield.mjs` shows this in the real window: a script and a frame
of an ad host blocked, a box hidden, the listed host still open as a page, and
blocking turned off for one site and for all.

## Video

The official CEF has no H.264 and AAC. A build with them needs Chromium's
sources and these arguments:

```
is_official_build=true proprietary_codecs=true ffmpeg_branding=Chrome
symbol_level=0 use_thin_lto=false chrome_pgo_phase=0
```

It takes about 200 GB, Visual Studio 2022 with C++ ATL and MFC, and many hours.
Both formats are covered by patents. Whether giving such a build to others needs
a licence has to be settled before one is published.

## Why it is not the product

- The official CEF has no H.264, AAC or protected video, so many videos do not
  play. WebView2 has them.
- WebView2 gets security updates from Windows. A CEF build gets them only when
  Nagi ships them, after CEF has.
- Pages lose the warnings and lists above.
- Closing takes one to two seconds instead of a few hundredths of one.
- The page menu has Nagi's entries but not Back, Refresh, Save as and Print,
  because Tauri's CEF runtime removes them.
- It needs an alpha of Tauri 3 and the patch below.

## Building

1. Get the CEF build that `cef` names (156.0.30) or a later one of the same
   branch from `cef-builds.spotifycdn.com`, check its SHA-1 and unpack it.
   `CEF_PATH` points to a folder with the contents of `Release` and `Resources`
   side by side, plus `include`, `libcef_dll` and `cmake`.
2. Put CMake and Ninja on `PATH`.
3. `node src-cef/setup.mjs` fetches `tauri-runtime-cef`, checks it and applies
   `src-cef/patches`.
4. `cargo build --release --manifest-path src-cef/Cargo.toml`
5. Put `nagi.dll` in a folder with CEF's files and `bootstrap.exe` renamed to
   `nagi.exe`.

`NAGI_EXE=<that folder>/nagi.exe pnpm test:desktop` runs the desktop tests on it.

## The patch

`src-cef/patches/tauri-runtime-cef.patch` does three things to the published
crate, and can go when Tauri does them itself:

- Passes the bootstrap's sandbox to CEF. Without it the runtime runs every page
  unsandboxed on Windows (Tauri pull request 16860).
- Lets Chromium finish its work before it is shut down. Without it Nagi crashes
  about every second time it closes with a page open.
- Lets Nagi hear about loading, addresses, icons, popups, keys and crashes of a
  page, decide about its requests, adds its menu entries, and refuses addresses that are not web pages, and keeps
  the interface's own files out of their reach.

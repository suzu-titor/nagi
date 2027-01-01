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
against people. How long a fix takes today, seen on 29 December 2026: Chrome published 156.0.8078.149 on
8 December and CEF had it on the 14th. Chrome's 156.0.8078.157 of 15 December and .159 of the 17th were
not in any CEF two weeks later, so nobody could have shipped them without patching CEF's branch
themselves. Then come our own build, a night on a strong computer, and the tests, a few hours.

`node src-cef/behind.mjs` says where we stand. It asks Chrome's and CEF's public lists, ends with 1 when
a fix is missing, and names the CEF to take. **Check Chromium fixes** runs it daily at 06:17 UTC
once the workflow and the pin are on the default branch. GitHub schedules run there only. Watch the
Actions failures. Exit 1 means behind, 2 means the check could not get an answer. The summary gives
the versions. This read-only check never builds, signs, or publishes anything. If behind:

1. put the CEF it names into `src-cef/versions.mjs`, and build it with the arguments below;
2. check the line for Manifest V2, run `sdk.mjs`, `setup.mjs` and `build.mjs`;
3. run the desktop tests, `chromium.mjs` and `engine-parts.mjs` first;
4. package, sign with the update key and publish. `latest-chromium.json` then offers it to everybody.

Chrome mends a branch for only a few weeks, or months on its extended channel, so about every eight weeks
the step is to a new branch, where the Rust binding and our patch have to follow. That takes days.

Whoever publishes this edition has to be ready to do those steps each time, within
days. Without that, WebView2 is the safer choice, and the edition should say so where it is offered.

## Video, and the question of a licence

The public Windows CEF build lacks H.264 and AAC. Both worked in our earlier custom 156 build.
The 158 build uses the same FFmpeg codec configuration. The name `Chrome` selects a set of FFmpeg
sources. It does not brand the browser.

```
is_official_build=true proprietary_codecs=true ffmpeg_branding=Chrome
symbol_level=0 blink_symbol_level=0 v8_symbol_level=0 use_thin_lto=false
chrome_pgo_phase=0 is_cfi=false use_siso=false
```

This leaves out profile-guided optimisation, ThinLTO and debug symbols. Revisit those choices and
the build time together when the toolchain changes.

**Distribution remains an owner decision.** Building from open source does not settle patent
licensing. Review the current [AVC](https://www.via-la.com/licensing-programs/avc-h-264/) and
[AAC](https://www.via-la.com/licensing-programs/aac/) programmes and the applicable agreements
before shipping bundled decoders. A royalty threshold alone does not establish permission. Another
option is the public CEF build, with the loss of playback that entails. This is technical background,
not legal advice.

### Can Windows supply both decoders?

Source review for Chromium 158.0.8127.108, without a playback result for this alternative:

- With FFmpeg enabled, [media/BUILD.gn](https://github.com/chromium/chromium/blob/5ff9b21a37fbc784561076fb23670ae4694bb605/media/BUILD.gn#L90-L94)
  rejects `proprietary_codecs=true ffmpeg_branding="Chromium"`. Even if that assertion were changed,
  the [Chromium configuration for Windows](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/42a2a7a2b2ceb0b1554af1e99a8cdaae189404bb/chromium/config/Chromium/win/x64/config_components.h)
  omits both decoders, their parsers and the raw AAC demuxer. It keeps the MP4 demuxer.
- The [Windows audio decoder](https://github.com/chromium/chromium/blob/5ff9b21a37fbc784561076fb23670ae4694bb605/media/filters/win/media_foundation_audio_decoder.cc#L102-L108)
  selects AAC only for xHE-AAC on Windows 11 22H2 or later. The [GPU media client](https://github.com/chromium/chromium/blob/5ff9b21a37fbc784561076fb23670ae4694bb605/media/mojo/services/gpu_mojo_media_client_win.cc)
  advertises that profile and uses Direct3D for video. It has no general software H.264 fallback.
- `--enable-features=MediaFoundationClearPlayback` selects a different [renderer](https://github.com/chromium/chromium/blob/5ff9b21a37fbc784561076fb23670ae4694bb605/content/renderer/media/media_factory.cc#L621-L673)
  on eligible Windows systems. It defaults off, requires a GPU channel and respects driver workarounds.
  For video it [initialises DXGI and a D3D11 device](https://github.com/chromium/chromium/blob/5ff9b21a37fbc784561076fb23670ae4694bb605/media/renderers/win/media_foundation_renderer.cc#L884-L1004)
  and presents through DirectComposition. Its retry still requests hardware. A working D3D device
  and hardware H.264 decoding are separate things. This switch cannot cover a machine without a
  suitable device. Falling back to the ordinary renderer still leaves the missing decoders.

A Windows-only implementation would need more than a flag. Audit demuxing and capability reports,
extend AAC profile selection and registration, and implement a sandboxed software fallback using
the Windows [H.264 transform](https://learn.microsoft.com/en-us/windows/win32/medfound/h-264-video-decoder)
with system-memory frames. Test normal MP4, Media Source Extensions, seeking, and machines with
no acceleration or missing media components. Also audit encoders such as OpenH264 separately.
None of this alternative is enabled here.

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
5. `node src-cef/build.mjs` builds the interface and then the program for release, with no path of the
   computer in it. A plain `cargo build` needs `--config src-cef/build-flags.toml`, and takes the
   interface that `pnpm build:ui` left.
6. `node src-cef/package.mjs` makes the installers.

### Building the Windows x64 engine in Actions

Use a public repository with standard GitHub-hosted runners. These jobs use one Windows runner
at a time for compilation, with three Ninja workers. The [Windows cross-build instructions](https://github.com/chromium/chromium/blob/5ff9b21a37fbc784561076fb23670ae4694bb605/docs/win_cross.md)
require a Windows SDK and Visual Studio archive for an external Linux builder. We use Visual Studio
2026, ATL/MFC and the SDK on the Windows image directly. The probe found about 25 GiB free on C:
and 220 GiB on D:. All trees and archives go on D:. Chromium requests SDK 28000. When only 26100
is installed the preparation script selects it in both toolchain scripts. Check this on every roll.

1. Run the update check first. In the [CEF index](https://cef-builds.spotifycdn.com/index.json),
   look at stable `windows64` entries. In `src-cef/engine/source.py` update the full version,
   the CEF and Chromium commit IDs and the CEF branch number. Match CEF's
   `CHROMIUM_BUILD_COMPATIBILITY.txt`, the Rust binding and `versions.mjs`. Review the MV2 line.
   **158.0.7 is a test target.** Chrome's Windows lists already include .109 and .110 after .108.
2. Run **Build CEF for Windows** on that branch. It fetches the pinned depot_tools and the
   Chromium DEPS tree, applies CEF's hooks and the checked one-line MV2 change, and runs
   `gn gen` for `Release_GN_x64`. Save the successful run ID. Its `sources` and `generated`
   artifacts expire in six days.
3. Run **Compile CEF for Windows** on the same branch with that ID. The default stops after two
   four-minute Ninja stages on separate workers. Select **full** to continue from those stages
   only after both pass. During migration only, before dispatch reaches the default branch, a
   push to `chromium-engine` with the commit subject `Build CEF from 12345 in full` starts this
   sequence for preparation run 12345. Omit ` in full` for the short proof.
4. Each stage restores the same paths. A 7-Zip archive preserves hidden Ninja logs and NTFS
   timestamps. The transport uses 1900 MiB volumes with no second compression and no Actions
   cache. Sources travel once from the preparation job. Only `src/out` is uploaded again.
   Each new job checks log sizes and object times, asks Ninja whether sampled objects need
   work, then checks that compilation left them alone. A mismatched compiler stops the build.
   A full stage budgets 280 minutes including downloads, then sends Ctrl+Break, leaving time
   within the [six-hour limit](https://docs.github.com/en/actions/reference/limits) to save progress.
   On failure rerun failed jobs within a day while the last checkpoint exists. Start fresh
   after source, toolchain or GN changes. Twenty full stages is a hard stop.
5. CEF's `make_distrib.py` creates the minimal directory. The workflow runs `sdk.mjs` on it,
   then runs the sandboxed bootstrap with `cefsimple.dll` and a temporary profile. Six generated
   clips must play to the end with video frames or nonzero audio samples. Hardware video
   decoding is disabled for this test. For the migration branch the SDK check uses the pinned
   158 binding checkout. A joined branch uses its own converter.
6. Download `cef-windows64-minimal`. Verify `SHA256SUMS` against the tarball and `build.json`.
   The latter records the source revisions, DEPS checksum, GN arguments, toolchain, build
   commits and DLL checksum. Extract the tarball and use the directory in step 2 under
   **Building**. Run Nagi's own desktop tests as well. No workflow here publishes a release.

The staged build idea comes from [ungoogled-chromium-windows](https://github.com/ungoogled-software/ungoogled-chromium-windows/blob/master/.github/workflows/reusable-build.yml).
The scripts here are independent. Run **Check the CEF build tools** to test the archive and
interruption code on a small Ninja project and the media harness in Linux Chrome. Neither test
establishes that the CEF binary works.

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

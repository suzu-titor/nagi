# Prepare a Windows release

The [release workflow](../.github/workflows/release.yml) builds from the selected
public commit on GitHub-hosted runners. Only a person can publish the draft.
The updater signature lets Nagi verify an update. Windows still sees an unsigned
program until the separate SignPath work below is complete.

## Build and review

1. Review the commit, including the workflow and build scripts. Wait for CI on
   the protected main branch. Use a new version such as `1.2.3` in `package.json`,
   the package section of `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.
   Check that the tag and release do not already exist. Describe the version in
   `CHANGELOG.md`: Nagi shows it before and after the update and in Settings.
2. In **Actions → Prepare Windows release → Run workflow**, select main and enter
   the version without `v`. Leave the trial box checked for a rehearsal. Download
   the run's trial artifact. It contains the app, both installers and
   `SHA256SUMS`. GitHub records provenance for each file. A trial needs no key,
   creates no draft and leaves out the updater manifest and signature.
3. For a draft, the owner adds the contents of the existing updater private key
   as `TAURI_SIGNING_PRIVATE_KEY` under **Settings → Secrets and variables →
   Actions → Repository secrets**. Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if
   encrypted. An absent password means an empty password. Keep a secure backup.
   The key must match the public key already shipped to users. Never put it
   in workflow inputs, logs or the repository.
4. Run again on the reviewed commit with the trial box cleared. Enter
   the release notes for GitHub. The updater takes its own from `CHANGELOG.md`. Check the run's commit and
   the draft target before publishing. If the run fails, check for an incomplete
   draft before retrying.
5. Extract the release artifact. Run `sha256sum -c SHA256SUMS` in Git Bash and
   `gh attestation verify nagi-setup.exe --repo suzu-titor/nagi`. Repeat the
   attestation check for the other files and confirm the expected workflow and
   commit. Compare the draft downloads against the same sums. Check that
   `latest.json` points to the versioned x64 installer under the matching
   `v1.2.3` tag and contains its exact trimmed `.sig` text.
6. Test a clean install with `nagi-setup.exe`, an upgrade from the previous
   release and uninstall in a disposable Windows environment. The wrapper
   embeds the versioned installer. Only the versioned installer goes through
   the updater. For the unified Chromium release, collect with
   `node scripts/release.mjs collect nagi-cef` (writes `latest.json` from
   `src-cef/target`, without a standalone `nagi.exe`); for a side-by-side trial
   edition built with `NAGI_SIDE_BY_SIDE=1`, collect with
   `node scripts/release.mjs collect nagi-chromium` (writes `latest-chromium.json`).
   Publish manually as the latest release after review, then check the public
   update URL and an update from the previous version.

## Apply for Windows signing

1. Review the [Foundation conditions](https://signpath.org/terms). Keep the
   source, build scripts, license and existing releases public. Enable two-factor
   authentication, review contributions, confirm the named reviewers and
   approvers, and link the [code signing policy](CODE_SIGNING.md) and
   [privacy page](../PRIVACY.md) from the home and download pages.
2. Collect the successful trial run, artifact and public release links.
   [Apply to SignPath Foundation](https://signpath.org/apply) as the repository
   owner. Describe both installers and the embedded uninstaller.
3. After acceptance, follow the [GitHub integration guide](https://docs.signpath.io/trusted-build-systems/github).
   Limit access to this repository. Configure the project, artifact layouts,
   trusted workflow and branch, signing policy and manual approvers with
   SignPath. Give the workflow only a submitter token in Actions secrets.
4. Add and review the signing steps before claiming Windows signing. Use
   GitHub-hosted jobs and pass the uploaded artifact IDs to the pinned
   SignPath action. Approve requests only after checking their origin.
   Arrange signing from the inside out with SignPath. Sign the app and
   uninstaller before sealing the NSIS package, finish any Windows signing of
   that package before creating its updater signature, then embed those exact
   installer bytes in the wrapper and sign the wrapper last.
5. Generate the manifest, checksums and provenance from the final files.
   Verify Windows signatures and test installation and updates before changing
   the public policy. Replacing an installer in an existing draft invalidates
   its checksums and may break updates. The current workflow makes no SignPath
   requests.

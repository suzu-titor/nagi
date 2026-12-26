# Code signing policy

**Nagi is not signed with a Windows certificate yet.** We are preparing an application to
[SignPath Foundation](https://signpath.org), which signs open source programs for free. Until a
release says otherwise, Windows warns before the installer runs.

If the application is accepted, this will apply: free code signing provided by
[SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Who does what

- Author, reviewer and approver: [suzu-titor](https://github.com/suzu-titor)

Changes from anyone else are reviewed before they are merged. Every release is approved by hand
before it is signed.

## What will be signed

Only what is built from this repository by GitHub Actions: `nagi.exe`, its uninstaller and
`nagi-setup.exe`. Nothing by other people is signed in Nagi's name.

## How to check a download today

Updates inside Nagi carry a signature made with Nagi's own key, and are refused without it.
For the installer, GitHub shows the SHA-256 of each file on
[the release page](https://github.com/suzu-titor/nagi/releases). Compare it with yours:

```
Get-FileHash .\nagi-setup.exe
```

## Privacy

This program does not transfer any information to other networked systems unless specifically
requested by the person installing or operating it, except for the requests listed in
[the privacy page](../PRIVACY.md), which can all be turned off.

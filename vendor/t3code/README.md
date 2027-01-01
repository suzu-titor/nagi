# Build, from T3 Code

Build is based on the open source [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc.
(MIT). Nagi is unofficial and not affiliated with or endorsed by them.

This folder holds what makes one out of the other. Neither upstream's source nor what is built from
it is in the repository.

| File          | What it does                                                               |
| ------------- | -------------------------------------------------------------------------- |
| `source.json` | The upstream commit, and the Node and pnpm versions it is built with       |
| `patches/`    | Our changes, applied in the order of their names                           |
| `fonts/`      | Newsreader for what Build asks first, copied in beside the patches         |
| `names.mjs`   | The rule by which sentences say Nagi instead of T3 Code. Credits stay      |
| `build.mjs`   | Gets the commit, applies all this, builds, and lays out `src-tauri/t3code` |

## Making it

```
node vendor/t3code/build.mjs
```

It needs git and about 6 GB of disk. It fetches the Node and pnpm named in `source.json` and compares
their hashes; `--node` and `--pnpm` take ones that are there. That Node ships too. The result is
`src-tauri/t3code`. A debug build of Nagi finds it there; `tauri.build-space.json` puts it beside the
program in the installer. Without it Nagi still builds and runs, with its earlier Build.

`--from <step>` starts later and `--only <step>` runs one: `tools`, `get`, `patch`, `install`, `web`,
`server`, `bundle`, `database`. The last one makes the empty database that new people begin with.

## Changing a patch

Work in the checkout (`.local/t3code`), then write the difference back with
`git diff --cached --full-index HEAD -- <paths>` before the names are changed. Each patch has files of
its own, so they never touch the same one. Keep them small: whatever can be a new file in a
`nagi` folder of theirs should be one, and an edited line should only call it.

## Moving to a newer upstream

1. Read its release notes and `docs/internals`, and look at what changed in the files our patches
   touch: `git diff <old> <new> -- $(git diff --name-only --cached HEAD)`.
2. Change `source.json`, run `--only get` and `--only patch`. A patch that no longer applies says
   where; mend it there.
3. Build, then run `tests/desktop/t3.mjs`. It covers what we rely on: the start and its secret, that
   no other site gets an answer, projects and conversations from outside, and the names.
4. Run `pnpm notices`, since other packages may ship now.

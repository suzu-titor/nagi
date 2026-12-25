# Contributing

Set up with the steps in the README, then read
[the architecture notes](docs/ARCHITECTURE.md).

## Before you open a pull request

```
pnpm format
pnpm check
```

`pnpm check` runs lint, types, interface tests, Clippy, rustfmt, and the Rust
tests, and checks that the third-party notices are current. After you change a
dependency or add bundled material, run `pnpm notices` and commit the result.

## Desktop tests

```
pnpm build
pnpm test:desktop
```

These drive the built app on Windows across the desktop suites listed in
[tests/desktop/README.md](tests/desktop/README.md) (including journey, modes,
layout, reading, research, home, new tab, apps, delegation, review, restart,
upgrade, keyboard, failures, settings, everyday, page tools, sky and shield),
with no agent account. They use disposable folders, keep their windows
off-screen, and leave screenshots and logs in `.local/desktop`. Set `NAGI_EXE`
to test another build. The agent in these tests is a simulation
(`tests/desktop/simulated-claude-cli`), so they do not prove that a real
provider works.

## Ground rules

- `src/lib/contracts.ts` describes everything that crosses between the
  interface and the core. Change both sides together.
- Treat pages, previews, Markdown and agent output as hostile input.
- Never add a capability for a webview other than `ui`.
- Migrations are append-only once released.
- Test what a person would notice: lost text, wrong project, unsafe content.
- Use made-up data in tests and screenshots.
- Keep interface text plain, in sentence case, and say what each control does.

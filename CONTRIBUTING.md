# Contributing

Set up with the steps in the README, then read
[the architecture notes](docs/ARCHITECTURE.md).

## Before you open a pull request

```
pnpm format
pnpm check
```

`pnpm check` runs lint, types, interface tests, Clippy and the Rust tests, and
checks that the third-party notices are current. After you change a dependency
or add bundled material, run `pnpm notices` and commit the result.

## Ground rules

- `src/lib/contracts.ts` describes everything that crosses between the
  interface and the core. Change both sides together.
- Treat pages, previews, Markdown and agent output as hostile input.
- Never add a capability for a webview other than `ui`.
- Migrations are append-only once released.
- Test what a person would notice: lost text, wrong project, unsafe content.
- Use made-up data in tests and screenshots.
- Keep interface text plain, in sentence case, and say what each control does.

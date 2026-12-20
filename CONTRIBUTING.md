# Contributing to PyForge

Thanks for helping build a Python IDE in the open!

## Development setup

```bash
npm install
npm run dev          # browser demo (no Rust needed)
npm run tauri dev    # desktop app (needs Rust + Tauri prerequisites)
```

Tauri prerequisites per OS: <https://v2.tauri.app/start/prerequisites/>

## Before you open a PR

```bash
npm test
npm run typecheck
npm run lint
cargo check --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml
```

- Keep changes focused; one feature/fix per PR.
- Match the existing module layout (`src/components`, `src/lib`,
  `src/modules`, `src-tauri/src/commands`).
- Never execute workspace code automatically, and never build shell strings
  for Python/pip/Git — argument arrays only. File commands must keep the
  workspace-containment checks in `security.rs`.
- If a feature is partial, say so in the UI and README. We don't ship
  placeholder buttons that pretend to work.
- Add or update unit tests for core logic (`src/__tests__`).

## Commit style

Conventional-ish prefixes are appreciated: `feat:`, `fix:`, `docs:`,
`refactor:`, `test:`, `ci:`.

## Reporting bugs

Use the bug-report issue template and include your OS, PyForge version,
Python version, and steps to reproduce.

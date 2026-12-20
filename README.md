# 🔥 PyForge

A lightweight, fast, **open-source IDE focused entirely on Python developers** —
a focused alternative to VS Code and PyCharm, built with **Tauri 2 + React +
TypeScript + Monaco + xterm.js** on the front and a **Rust** backend.
Runs on **Windows, macOS (Apple Silicon + Intel), Linux, and the web**.

> **Status: v0.2.0.** The full editing loop works end to end, including a
> real **Pyright LSP session** (diagnostics, completion, hover, cross-file
> definition/references) and a real **debugpy DAP debugger** (breakpoints,
> stepping, call stack, variables) in the desktop build, plus in-browser
> Python execution via **Pyodide** in the web build. See
> [Known limitations](#known-limitations) for the honest list of what's not
> done yet.

<!-- Screenshot placeholder: add docs/screenshot.png and uncomment
![PyForge screenshot](docs/screenshot.png)
-->

## Platforms

| Platform | How to get it | Notes |
| --- | --- | --- |
| **Windows** x64 | `PyForge_*_x64-setup.exe` (NSIS) or `PyForge_*_x64_en-US.msi` from a GitHub Release, or build locally (below) | Full desktop feature set |
| **macOS** Apple Silicon | `PyForge_*_aarch64.dmg` | Full desktop feature set |
| **macOS** Intel | `PyForge_*_x64.dmg` | Full desktop feature set |
| **Linux** x64 | `PyForge_*_amd64.deb` or `PyForge_*_amd64.AppImage` | Full desktop feature set |
| **Web** | Host the static `dist-web/` build anywhere (`npm run build:web`), or use the packaged `PyForge-web.zip` | In-browser workspace + Pyodide execution; see web limits below |

Installers are produced by the included GitHub Actions **Release** workflow
(`.github/workflows/release.yml`): push a tag like `v0.2.0` to get a draft
release with all installers, or trigger it manually
(Actions → Release → Run workflow) to get installers as workflow artifacts
without a tag.

> **Unsigned builds:** CI-produced binaries are not code-signed, so Windows
> SmartScreen and macOS Gatekeeper will warn on first launch (right-click →
> Open on macOS). Signing/notarisation can be enabled later by adding the
> standard secrets (`APPLE_CERTIFICATE`, `APPLE_SIGNING_IDENTITY`,
> `APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID`, a Windows code-signing
> certificate) — `tauri-action` picks them up from the environment.

## Features

**Editor & workspace**

- 📁 File explorer with collapsible tree; create / rename / delete files & folders
- 🗂 Tabbed Monaco editor with dirty (unsaved) indicators
- 🐍 Python syntax highlighting, bracket colourisation, code folding, minimap
- 🔍 Workspace search & replace-all (case-sensitive toggle, click to jump)
- ⌘ Command palette with fuzzy search over commands **and** files
- 🎨 Light/dark themes; persistent settings (font, tab size, wrap, minimap)
- ⌨️ Customisable keybindings for save / run / palette / terminal
- 📊 Status bar: Python version, venv, Git branch, cursor, problems, LSP/debug state
- 🕘 Recent projects + workspace/tab restore across restarts
- 🧩 Extension registry: extensions register commands into the palette
  (a built-in sample extension ships in the app; see `docs/EXTENSIONS.md`)

**Pyright LSP IntelliSense** (desktop)

- 💡 Real `pyright-langserver --stdio` session, resolved from the workspace
  `node_modules/.bin`, the selected interpreter/venv bin dir, `.venv`, or PATH
- ✅ Live type diagnostics → editor markers + Problems panel as you type
- ⌨️ Completion, hover documentation, cross-file go-to-definition (opens the
  target tab), and find-references (peek)
- 🔁 Restarts automatically when the workspace or interpreter changes;
  status shown in the status bar and Python panel, with one-click
  `pip install pyright` if it's missing
- 🛟 Graceful fallback to built-in keyword/builtin completion, hover docs,
  same-file definition, and `compile()` syntax diagnostics when Pyright is
  unavailable (and always in the web build)

**debugpy debugger** (desktop)

- 🐞 Real DAP session against `<interpreter> -m debugpy.adapter`
- 🔴 Gutter breakpoints (persisted; editable live during a session)
- ▶️ Continue, step over / into / out, pause, stop; current-line highlight
- 🥞 Call stack (click a frame to navigate), expandable scopes/variables
- 🖥 Debug console capturing program stdout/stderr via DAP output events
- 📦 Clear in-app messaging + one-click `pip install debugpy` into the
  selected interpreter when debugpy is missing

**Python tooling** (desktop)

- ▶️ Run the current Python file with streamed stdout/stderr and exit code
- ⌨️ Integrated terminal: a real PTY running your shell
- 🔎 Interpreter & virtual-environment detection (`.venv`/`venv` first, then PATH)
- 📦 Create `.venv`; pip list / install / uninstall for the selected interpreter
- ⎇ Git: branch in the status bar, changed files, diff view, stage, commit

**Web build**

- 🌐 Static site (`npm run build:web` → `dist-web/`, relative asset paths —
  host it anywhere, including under a sub-path)
- 🐍 **Run executes Python in the browser via Pyodide**, loaded on demand
  from CDN on first run (~10 MB, then browser-cached), streaming
  stdout/stderr to the output panel; imports between workspace files work
- 📂 Import files by upload, or a whole folder via the File System Access
  API where available (Chromium); download the current file or the whole
  workspace as a `.zip`
- 💾 Workspace persists in `localStorage` between visits
- ⚠️ Web limits (labelled in the UI, not faked): no real terminal, venv,
  pip, Git, Pyright server, or debugger in the browser — those need the
  desktop build. Built-in completion/hover assistance remains.

**Security posture**

- Workspace code is **never executed automatically** — Pyright only analyses
  it; execution happens solely on explicit Run, Debug, pip, Git, or
  terminal actions.
- All Rust-side process invocations (Python, pip, Git, pyright-langserver,
  debugpy) use **argument arrays**, never shell strings. Pip specs are
  additionally validated.
- File commands canonicalise paths and reject anything escaping the
  workspace root (including via symlinks).

## Known limitations

| Area | Status |
| --- | --- |
| Split editor | Not implemented. |
| Open-folder dialog (desktop) | Asks for an absolute path (with recents listed); a native picker via `tauri-plugin-dialog` is planned. The web build has upload/folder import. |
| Third-party extensions from disk | Registry + API work in-process; loading/sandboxing external extensions is planned. |
| Terminal | Single PTY session (no split/multiple terminals yet). Web build has a labelled mini-shell only. |
| LSP document sync | Full-document sync (debounced) rather than incremental edits — correct, slightly chattier on very large files. |
| Debugger console | `internalConsole` only (output events); no integrated-terminal debugging or stdin input to the debuggee. |
| Code signing | CI installers are unsigned (see Platforms). |

## Getting started

### Prerequisites

- Node.js 20+ and npm
- For the desktop build: Rust (stable) + Tauri 2 system dependencies —
  see <https://v2.tauri.app/start/prerequisites/>
  (Linux: `webkit2gtk-4.1`, `libayatana-appindicator3`, `librsvg2`, etc.)
- Python 3.10+ on PATH (for running/debugging code from the IDE)
- For IntelliSense: `pip install pyright` in your venv (or
  `npm install -D pyright` in the workspace) — or use the one-click install
  in the 🐍 Python panel
- For debugging: `pip install debugpy` in the selected interpreter — or the
  one-click install in the 🐞 Debug panel

### Web build (no Rust needed)

```bash
npm install
npm run dev          # dev server at http://localhost:1420
npm run build:web    # static site in dist-web/ — deploy anywhere
npm run preview:web  # preview the built site
```

### Desktop app (development)

```bash
npm install
npm run tauri dev
```

Then **Open Folder…**, enter the absolute path of a project (try
`samples/hello-pyforge`), pick an interpreter in the 🐍 panel, and press
▶ Run — or set a breakpoint in the gutter and press 🐞 in the Debug panel.
Pyright starts automatically when a workspace opens (status in the status
bar).

### Production builds

```bash
npm run tauri build   # installers for your OS in src-tauri/target/release/bundle
```

Bundle targets per platform live in `src-tauri/tauri.{windows,macos,linux}.conf.json`
(Windows: NSIS + MSI; macOS: app + dmg; Linux: deb + AppImage). Cross-platform
installers (including both macOS architectures) are built by the Release
workflow — see [Platforms](#platforms).

### Tests & checks

```bash
npm test              # vitest unit tests (utils, demo FS, protocol framing,
                      # JSON-RPC, LSP/DAP clients + mapping, Pyodide, zip)
npm run typecheck     # TypeScript strict
npm run lint          # ESLint
npm run build         # desktop frontend build
npm run build:web     # web build (dist-web/)
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo check --manifest-path src-tauri/Cargo.toml   # needs Tauri system deps
```

Real-protocol smoke tests drive the actual servers through the shipped
client code:

```bash
python3 -m venv /tmp/pyforge-test-venv
/tmp/pyforge-test-venv/bin/pip install debugpy pyright
npm run smoke:protocols
# LSP: initialize → diagnostics for a deliberate type error → hover →
#      cross-file definition → references → completion
# DAP: initialize → launch → breakpoint stop → stack/variables →
#      step over → continue → terminated, output captured
```

The Pyodide runner has a headless smoke test too — see
`scripts/smoke-pyodide.mjs`.

## Architecture

```
src/
  components/   Explorer, EditorPane (Monaco), TerminalPanel (xterm),
                SidePanels (search/git/python/debug/settings),
                CommandPalette, StatusBar
  lib/          filesystem.ts  WorkspaceFs contract: TauriFs + DemoFs (web)
                backend.ts     typed wrappers over Rust commands + LSP/DAP transports
                protocol.ts    Content-Length framing + JSON-RPC client (tested)
                monaco.ts      local Monaco setup + LSP-backed Python providers
                pyodide.ts     in-browser Python execution for the web build
                webfiles.ts    web import/download (upload, FS Access API, zip)
                zip.ts         minimal ZIP writer for workspace download
                utils.ts       tree/fuzzy/shortcut/search helpers (tested)
  modules/      lsp.ts (Pyright client), debugger.ts (debugpy DAP client),
                extensions.ts
  store/        useIdeStore.ts (Zustand + persistence; owns LSP/DAP lifecycles)
src-tauri/src/
  commands/     fs.rs · python.rs · git.rs · terminal.rs (PTY) · tools.rs
                protocol.rs    framed stdio bridges for pyright-langserver
                               and debugpy.adapter (events ↔ frontend)
  security.rs   workspace path containment, interpreter/pip validation
  models.rs     serde types shared with the frontend
scripts/        smoke-protocols.ts (real LSP/DAP), smoke-pyodide.mjs
samples/        hello-pyforge sample project
docs/           EXTENSIONS.md
```

Protocol logic lives in pure, unit-tested TypeScript clients
(`src/modules/lsp.ts`, `src/modules/debugger.ts`, `src/lib/protocol.ts`)
behind a `MessageTransport` abstraction: on desktop the Rust bridge does
Content-Length framing on the child-process pipes and exchanges whole JSON
messages over Tauri events/commands; in tests the same clients run over
Node stdio against the real servers. The browser build swaps the
filesystem adapter and execution engine (Pyodide), not the UI, so web
behaviour tracks the real app.

## Roadmap

1. Native folder/file dialogs (`tauri-plugin-dialog`), split editor,
   multiple terminals.
2. Loadable, sandboxed third-party extensions.
3. Test explorer (pytest discovery/run), formatter integration (ruff/black),
   Jupyter notebook support.
4. Incremental LSP sync, rename/signature-help/code actions; DAP
   integrated-terminal console and debuggee stdin.
5. Signed/notarised release binaries.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports and feature requests are
welcome via GitHub Issues. By participating you agree to the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

[MIT](LICENSE) © PyForge contributors

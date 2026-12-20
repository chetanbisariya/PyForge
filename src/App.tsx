import { useEffect, useState } from "react";
import Explorer from "./components/Explorer";
import EditorPane from "./components/EditorPane";
import TerminalPanel from "./components/TerminalPanel";
import CommandPalette from "./components/CommandPalette";
import StatusBar from "./components/StatusBar";
import { DebugPanel, GitPanel, PythonPanel, SearchPanel, SettingsPanel } from "./components/SidePanels";
import { useIdeStore } from "./store/useIdeStore";
import type { BottomPanel, SidebarPanel } from "./types";
import { matchesShortcut, basename } from "./lib/utils";
import { activateExtension } from "./modules/extensions";
import {
  downloadCurrentFile,
  downloadWorkspaceZip,
  importLocalFolder,
  importUploadedFiles,
} from "./lib/webfiles";

const ACTIVITY: { id: SidebarPanel; icon: string; label: string }[] = [
  { id: "explorer", icon: "🗂", label: "Explorer" },
  { id: "search", icon: "🔍", label: "Search" },
  { id: "git", icon: "⎇", label: "Source Control" },
  { id: "python", icon: "🐍", label: "Python" },
  { id: "debug", icon: "🐞", label: "Run & Debug" },
  { id: "settings", icon: "⚙", label: "Settings" },
];

// A built-in extension, proving the extension registry end-to-end: its
// command appears in the command palette like any third-party one would.
let extensionsActivated = false;
function activateBuiltins() {
  if (extensionsActivated) return;
  extensionsActivated = true;
  activateExtension({
    manifest: {
      id: "pyforge.hello",
      name: "PyForge Hello",
      version: "0.2.0",
      description: "Sample built-in extension",
    },
    activate(api) {
      api.registerCommand({
        id: "pyforge.hello.greet",
        title: "PyForge Hello: Greet",
        run: () => useIdeStore.getState().setNotice("Hello from the PyForge extension API 👋"),
      });
    },
  });
}

export default function App() {
  const sidebar = useIdeStore((s) => s.sidebar);
  const setSidebar = useIdeStore((s) => s.setSidebar);
  const bottom = useIdeStore((s) => s.bottom);
  const setBottom = useIdeStore((s) => s.setBottom);
  const bottomVisible = useIdeStore((s) => s.bottomVisible);
  const toggleBottom = useIdeStore((s) => s.toggleBottom);
  const settings = useIdeStore((s) => s.settings);
  const output = useIdeStore((s) => s.output);
  const clearOutput = useIdeStore((s) => s.clearOutput);
  const problems = useIdeStore((s) => s.problems);
  const openFile = useIdeStore((s) => s.openFile);
  const notice = useIdeStore((s) => s.notice);
  const setNotice = useIdeStore((s) => s.setNotice);
  const fsKind = useIdeStore((s) => s.fsKind);
  const workspaceRoot = useIdeStore((s) => s.workspaceRoot);
  const openWorkspace = useIdeStore((s) => s.openWorkspace);
  const recents = useIdeStore((s) => s.recents);
  const runActive = useIdeStore((s) => s.runActive);
  const saveActive = useIdeStore((s) => s.saveActive);
  const running = useIdeStore((s) => s.running);
  const activePath = useIdeStore((s) => s.activePath);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    activateBuiltins();
    void useIdeStore.getState().init();
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", settings.theme === "dark");
  }, [settings.theme]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(t);
  }, [notice, setNotice]);

  // Global keybindings (customisable in Settings).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const kb = useIdeStore.getState().settings.keybindings;
      if (matchesShortcut(kb.palette, e)) {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (matchesShortcut(kb.save, e)) {
        e.preventDefault();
        void saveActive().catch((err) => setNotice(String(err)));
      } else if (matchesShortcut(kb.run, e)) {
        e.preventDefault();
        void runActive();
      } else if (matchesShortcut(kb.terminal, e)) {
        e.preventDefault();
        toggleBottom();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [saveActive, runActive, toggleBottom, setNotice]);

  const openFolder = () => {
    if (fsKind !== "tauri") {
      // Web build: File System Access API where available, else upload.
      void importLocalFolder()
        .then((ok) => {
          if (!ok) {
            setNotice("This browser has no folder picker — use Import files instead.");
          }
        })
        .catch((err) => setNotice(String(err)));
      return;
    }
    const path = window.prompt(
      `Open folder — enter an absolute path${recents.length ? `\nRecent:\n${recents.join("\n")}` : ""}`,
      workspaceRoot,
    );
    if (path) void openWorkspace(path).catch((err) => setNotice(String(err)));
  };

  const bottomTabs: { id: BottomPanel; label: string }[] = [
    { id: "terminal", label: "Terminal" },
    { id: "output", label: "Output" },
    { id: "problems", label: `Problems (${problems.length})` },
  ];

  return (
    <div className="flex h-full flex-col bg-white text-gray-900 dark:bg-ink-900 dark:text-gray-100">
      {/* Title / action bar */}
      <header className="flex items-center gap-3 border-b border-black/10 px-3 py-1.5 dark:border-white/10">
        <span className="font-bold">🔥 PyForge</span>
        <button className="text-sm opacity-80 hover:opacity-100" onClick={openFolder}>Open Folder…</button>
        <button className="text-sm opacity-80 hover:opacity-100" onClick={() => setPaletteOpen(true)}>
          Command Palette <span className="opacity-50">{settings.keybindings.palette}</span>
        </button>
        {fsKind !== "tauri" && (
          <>
            <label className="cursor-pointer text-sm opacity-80 hover:opacity-100">
              Import files
              <input type="file" multiple className="hidden"
                onChange={(e) => {
                  if (e.target.files) void importUploadedFiles(e.target.files);
                  e.target.value = "";
                }} />
            </label>
            <button className="text-sm opacity-80 hover:opacity-100"
              disabled={!activePath} onClick={downloadCurrentFile}>
              Download file
            </button>
            <button className="text-sm opacity-80 hover:opacity-100"
              onClick={() => void downloadWorkspaceZip()}>
              Download workspace (.zip)
            </button>
          </>
        )}
        <span className="flex-1" />
        <button
          className="rounded bg-green-600 px-3 py-1 text-sm font-medium text-white hover:bg-green-500 disabled:opacity-50"
          disabled={!activePath || running}
          onClick={() => void runActive()}
          title={`Run current file (${settings.keybindings.run})`}
        >
          ▶ {running ? "Running…" : "Run"}
        </button>
        <button
          className="rounded border border-black/20 px-3 py-1 text-sm dark:border-white/20"
          disabled={!activePath}
          onClick={() => void saveActive().catch((err) => setNotice(String(err)))}
        >
          Save
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Activity bar */}
        <nav className="flex w-12 flex-col items-center gap-1 border-r border-black/10 py-2 dark:border-white/10">
          {ACTIVITY.map((item) => (
            <button
              key={item.id}
              title={item.label}
              onClick={() => setSidebar(item.id)}
              className={`flex h-10 w-10 items-center justify-center rounded text-lg ${
                sidebar === item.id ? "bg-amber-500/25" : "opacity-60 hover:opacity-100"
              }`}
            >
              {item.icon}
            </button>
          ))}
        </nav>

        {/* Sidebar */}
        <aside className="w-72 shrink-0 overflow-hidden border-r border-black/10 bg-gray-50 dark:border-white/10 dark:bg-ink-850">
          {sidebar === "explorer" && <Explorer />}
          {sidebar === "search" && <SearchPanel />}
          {sidebar === "git" && <GitPanel />}
          {sidebar === "python" && <PythonPanel />}
          {sidebar === "debug" && <DebugPanel />}
          {sidebar === "settings" && <SettingsPanel />}
        </aside>

        {/* Editor + bottom panel */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <EditorPane />
          </div>
          {bottomVisible && (
            <section className="flex h-56 shrink-0 flex-col border-t border-black/10 dark:border-white/10">
              <div className="flex items-center gap-1 px-2 py-1">
                {bottomTabs.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setBottom(tab.id)}
                    className={`rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wider ${
                      bottom === tab.id ? "bg-amber-500/25" : "opacity-60 hover:opacity-100"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
                <span className="flex-1" />
                {bottom === "output" && (
                  <button className="text-xs opacity-60 hover:opacity-100" onClick={clearOutput}>Clear</button>
                )}
                <button className="text-xs opacity-60 hover:opacity-100" onClick={toggleBottom} title="Hide panel">✕</button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                {bottom === "terminal" && <TerminalPanel />}
                {bottom === "output" && (
                  <div className="h-full overflow-auto px-3 py-1 font-mono text-sm">
                    {output.length === 0 && <p className="opacity-50">Run a Python file to see output here.</p>}
                    {output.map((line, i) => (
                      <div key={i} className={
                        line.stream === "stderr" ? "text-red-500" : line.stream === "info" ? "opacity-60" : ""
                      }>
                        {line.text || " "}
                      </div>
                    ))}
                  </div>
                )}
                {bottom === "problems" && (
                  <div className="h-full overflow-auto px-3 py-1 text-sm">
                    {problems.length === 0 && (
                      <p className="opacity-50">No problems. Pyright diagnostics appear here in the desktop build; without Pyright, saving runs a syntax check.</p>
                    )}
                    {problems.map((p, i) => (
                      <button key={i} className="block w-full rounded px-1 py-0.5 text-left hover:bg-black/10 dark:hover:bg-white/10"
                        onClick={() => void openFile(p.path).then(() =>
                          setTimeout(() => window.dispatchEvent(
                            new CustomEvent("pyforge:reveal", { detail: { line: p.line } })), 60))}>
                        {p.severity === "error" ? "⛔" : "⚠️"} {basename(p.path)}:{p.line}:{p.column} — {p.message}
                        <span className="opacity-50"> ({p.source})</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>

      <StatusBar />
      {notice && (
        <div className="fixed bottom-10 right-4 z-50 max-w-sm rounded bg-gray-900 px-4 py-2 text-sm text-white shadow-xl dark:bg-gray-100 dark:text-gray-900">
          {notice}
        </div>
      )}
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
    </div>
  );
}

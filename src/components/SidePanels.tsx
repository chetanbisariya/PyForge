import { useCallback, useEffect, useState } from "react";
import type { GitFileStatus, PipPackage, SearchHit, ToolStatus } from "../types";
import { currentFs, useIdeStore } from "../store/useIdeStore";
import { basename, replaceInText, validatePackageSpec } from "../lib/utils";
import {
  checkDebugpy,
  checkPyright,
  createVenv,
  gitCommit,
  gitDiff,
  gitStage,
  gitStatus,
  pipInstall,
  pipList,
  pipUninstall,
} from "../lib/backend";
import { buildLaunchConfig, type DapVariable } from "../modules/debugger";

const inputCls =
  "w-full rounded border border-black/20 bg-transparent px-2 py-1 text-sm dark:border-white/20";
const btnCls =
  "rounded bg-amber-500 px-2 py-1 text-sm font-medium text-black hover:bg-amber-400 disabled:opacity-50";
const ghostBtn =
  "rounded border border-black/20 px-2 py-1 text-sm hover:bg-black/10 dark:border-white/20 dark:hover:bg-white/10 disabled:opacity-50";

function reveal(line: number) {
  setTimeout(() => window.dispatchEvent(new CustomEvent("pyforge:reveal", { detail: { line } })), 60);
}

/* ---------------- Search & replace ---------------- */

export function SearchPanel() {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const openFile = useIdeStore((s) => s.openFile);
  const setNotice = useIdeStore((s) => s.setNotice);
  const refreshTree = useIdeStore((s) => s.refreshTree);

  const search = async () => {
    setBusy(true);
    try {
      setHits(await currentFs().search(query, caseSensitive));
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  };

  const replaceAll = async () => {
    if (!query || !window.confirm(`Replace all occurrences of "${query}"?`)) return;
    const fs = currentFs();
    const paths = [...new Set(hits.map((h) => h.path))];
    let total = 0;
    for (const path of paths) {
      const original = await fs.read(path);
      const { content, count } = replaceInText(original, query, replacement, caseSensitive);
      if (count > 0) {
        await fs.write(path, content);
        total += count;
      }
    }
    setNotice(`Replaced ${total} occurrence(s) in ${paths.length} file(s). Reopen files to see changes.`);
    await refreshTree();
    await search();
  };

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Search</h2>
      <input className={inputCls} placeholder="Search workspace…" value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void search()} />
      <input className={inputCls} placeholder="Replace with…" value={replacement}
        onChange={(e) => setReplacement(e.target.value)} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
        Case sensitive
      </label>
      <div className="flex gap-2">
        <button className={btnCls} disabled={busy || !query} onClick={() => void search()}>Search</button>
        <button className={ghostBtn} disabled={hits.length === 0} onClick={() => void replaceAll()}>Replace all</button>
      </div>
      <p className="text-xs opacity-60">{hits.length} result(s)</p>
      <div className="min-h-0 flex-1 overflow-auto">
        {hits.map((hit, i) => (
          <button key={`${hit.path}-${hit.line}-${i}`}
            className="block w-full rounded px-2 py-1 text-left text-sm hover:bg-black/10 dark:hover:bg-white/10"
            onClick={() => void openFile(hit.path).then(() => reveal(hit.line))}>
            <span className="font-medium">{basename(hit.path)}:{hit.line}</span>
            <span className="block truncate font-mono text-xs opacity-70">{hit.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------- Git ---------------- */

export function GitPanel() {
  const workspaceRoot = useIdeStore((s) => s.workspaceRoot);
  const fsKind = useIdeStore((s) => s.fsKind);
  const branch = useIdeStore((s) => s.branch);
  const appendOutput = useIdeStore((s) => s.appendOutput);
  const setBottom = useIdeStore((s) => s.setBottom);
  const setNotice = useIdeStore((s) => s.setNotice);
  const [files, setFiles] = useState<GitFileStatus[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    if (fsKind !== "tauri") return;
    try {
      setFiles(await gitStatus(workspaceRoot));
      setError("");
    } catch (err) {
      setError(String(err));
      setFiles([]);
    }
  }, [workspaceRoot, fsKind]);

  useEffect(() => { void refresh(); }, [refresh]);

  if (fsKind !== "tauri") {
    return <div className="p-3 text-sm opacity-70">Git integration needs the desktop build (it runs your local <code>git</code>).</div>;
  }

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">
        Source Control {branch && <span className="normal-case">· ⎇ {branch}</span>}
      </h2>
      <button className={ghostBtn} onClick={() => void refresh()}>↻ Refresh</button>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        {files.length === 0 && !error && <p className="text-sm opacity-60">Working tree clean.</p>}
        {files.map((f) => (
          <div key={f.path} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-black/10 dark:hover:bg-white/10">
            <span className="w-6 shrink-0 font-mono text-xs text-amber-500">{f.status}</span>
            <span className="flex-1 truncate" title={f.path}>{f.path}</span>
            <button className="text-xs opacity-70 hover:opacity-100" title="View diff"
              onClick={() => void gitDiff(workspaceRoot, f.path)
                .then((diff) => {
                  setBottom("output");
                  appendOutput({ stream: "info", text: `--- diff ${f.path} ---` });
                  (diff || "(no diff — untracked or staged)").split("\n")
                    .forEach((text) => appendOutput({ stream: "stdout", text }));
                })
                .catch((err) => setNotice(String(err)))}>
              diff
            </button>
            <button className="text-xs opacity-70 hover:opacity-100" title="Stage"
              onClick={() => void gitStage(workspaceRoot, f.path).then(refresh).catch((err) => setNotice(String(err)))}>
              stage
            </button>
          </div>
        ))}
      </div>
      <input className={inputCls} placeholder="Commit message" value={message}
        onChange={(e) => setMessage(e.target.value)} />
      <button className={btnCls} disabled={!message.trim()}
        onClick={() => void gitCommit(workspaceRoot, message)
          .then((out) => { setNotice(out.trim().split("\n")[0]); setMessage(""); return refresh(); })
          .catch((err) => setNotice(String(err)))}>
        Commit staged changes
      </button>
    </div>
  );
}

/* ---------------- Python environment ---------------- */

export function PythonPanel() {
  const interpreters = useIdeStore((s) => s.interpreters);
  const settings = useIdeStore((s) => s.settings);
  const setSettings = useIdeStore((s) => s.setSettings);
  const workspaceRoot = useIdeStore((s) => s.workspaceRoot);
  const fsKind = useIdeStore((s) => s.fsKind);
  const refreshEnvironment = useIdeStore((s) => s.refreshEnvironment);
  const appendOutput = useIdeStore((s) => s.appendOutput);
  const setBottom = useIdeStore((s) => s.setBottom);
  const setNotice = useIdeStore((s) => s.setNotice);
  const [packages, setPackages] = useState<PipPackage[]>([]);
  const [spec, setSpec] = useState("");
  const [busy, setBusy] = useState("");
  const [pyright, setPyright] = useState<ToolStatus | null>(null);
  const [debugpy, setDebugpy] = useState<ToolStatus | null>(null);
  const lspStatus = useIdeStore((s) => s.lspStatus);
  const lspDetail = useIdeStore((s) => s.lspDetail);
  const startLsp = useIdeStore((s) => s.startLsp);

  const log = (text: string) => {
    setBottom("output");
    text.split("\n").forEach((t) => appendOutput({ stream: "stdout", text: t }));
  };

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    try {
      log(await fn());
    } catch (err) {
      log(String(err));
    } finally {
      setBusy("");
    }
  };

  if (fsKind !== "tauri") {
    return (
      <div className="space-y-2 p-3 text-sm opacity-80">
        <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Python</h2>
        <p>Interpreter detection, virtual environments, pip, the Pyright language server and the debugpy debugger run in the desktop build.</p>
        <p className="opacity-70">In the web build, <strong>Run</strong> executes Python in your browser via Pyodide, and the workspace persists in local storage. Built-in completion/hover assistance remains available.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Python Interpreter</h2>
      <div className="space-y-1">
        {interpreters.length === 0 && <p className="text-sm opacity-60">No interpreters detected yet.</p>}
        {interpreters.map((interp) => (
          <label key={interp.path} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-black/10 dark:hover:bg-white/10">
            <input type="radio" className="mt-1" name="interpreter"
              checked={settings.interpreter === interp.path}
              onChange={() => setSettings({ interpreter: interp.path })} />
            <span className="min-w-0">
              <span className="block truncate font-mono text-xs">{interp.path}</span>
              <span className="text-xs opacity-60">{interp.version} · {interp.source}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={ghostBtn} onClick={() => void refreshEnvironment()}>↻ Detect</button>
        <button className={ghostBtn} disabled={!settings.interpreter || busy !== ""}
          onClick={() => void run("venv", async () => {
            const path = await createVenv(settings.interpreter, workspaceRoot);
            await refreshEnvironment();
            setSettings({ interpreter: path });
            return `Created virtual environment: ${path}`;
          })}>
          Create .venv
        </button>
      </div>

      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Packages (pip)</h2>
      <div className="flex gap-2">
        <input className={inputCls} placeholder="package or package==1.2.3" value={spec}
          onChange={(e) => setSpec(e.target.value)} />
        <button className={btnCls} disabled={!settings.interpreter || busy !== ""}
          onClick={() => {
            if (!validatePackageSpec(spec)) { setNotice("Invalid package spec."); return; }
            void run("install", () => pipInstall(settings.interpreter, spec.trim()));
          }}>
          Install
        </button>
      </div>
      <button className={ghostBtn} disabled={!settings.interpreter || busy !== ""}
        onClick={() => void run("list", async () => {
          const list = await pipList(settings.interpreter);
          setPackages(list);
          return `${list.length} package(s) installed.`;
        })}>
        List installed
      </button>
      <div className="space-y-0.5">
        {packages.map((pkg) => (
          <div key={pkg.name} className="flex items-center gap-2 text-sm">
            <span className="flex-1 truncate">{pkg.name} <span className="opacity-60">{pkg.version}</span></span>
            <button className="text-xs text-red-500" disabled={busy !== ""}
              onClick={() => void run("uninstall", () => pipUninstall(settings.interpreter, pkg.name))}>
              uninstall
            </button>
          </div>
        ))}
      </div>

      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Language tools</h2>
      <div className="flex flex-wrap gap-2">
        <button className={ghostBtn} onClick={() => void checkPyright(workspaceRoot, settings.interpreter).then(setPyright)}>Check Pyright</button>
        <button className={ghostBtn} disabled={!settings.interpreter}
          onClick={() => void checkDebugpy(settings.interpreter).then(setDebugpy)}>Check debugpy</button>
      </div>
      {pyright && <p className="text-sm">{pyright.available ? `✅ Pyright ${pyright.version ?? ""}` : `⚠️ ${pyright.detail}`}</p>}
      {debugpy && <p className="text-sm">{debugpy.available ? `✅ debugpy ${debugpy.version ?? ""}` : `⚠️ ${debugpy.detail}`}</p>}
      <p className="text-sm">
        LSP: <strong>{lspStatus}</strong>
        {lspDetail && <span className="block text-xs opacity-70">{lspDetail}</span>}
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={ghostBtn} onClick={() => void startLsp()}>↻ Restart Pyright</button>
        <button className={ghostBtn} disabled={!settings.interpreter || busy !== ""}
          onClick={() => void run("install pyright", async () => {
            const out = await pipInstall(settings.interpreter, "pyright");
            await startLsp();
            return out;
          })}>
          Install pyright
        </button>
        <button className={ghostBtn} disabled={!settings.interpreter || busy !== ""}
          onClick={() => void run("install debugpy", () => pipInstall(settings.interpreter, "debugpy"))}>
          Install debugpy
        </button>
      </div>
      {busy && <p className="text-sm opacity-60">Working: {busy}…</p>}
    </div>
  );
}

/* ---------------- Debugger ---------------- */

function VariableRow({ variable, depth }: { variable: DapVariable; depth: number }) {
  const [expanded, setExpanded] = useState(false);
  const children = useIdeStore((s) => s.debugVariables[variable.variablesReference]);
  const loadDebugVariables = useIdeStore((s) => s.loadDebugVariables);
  const expandable = variable.variablesReference > 0;
  return (
    <div style={{ marginLeft: depth * 14 }}>
      <button
        className="flex w-full items-baseline gap-1 rounded px-1 py-0.5 text-left font-mono text-xs hover:bg-black/10 dark:hover:bg-white/10"
        onClick={() => {
          if (!expandable) return;
          if (!expanded) void loadDebugVariables(variable.variablesReference);
          setExpanded(!expanded);
        }}
        title={variable.type ?? ""}
      >
        <span className="w-3 shrink-0 opacity-60">{expandable ? (expanded ? "▾" : "▸") : ""}</span>
        <span className="font-semibold">{variable.name}</span>
        <span className="truncate opacity-80">= {variable.value}</span>
        {variable.type && <span className="shrink-0 opacity-50">{variable.type}</span>}
      </button>
      {expanded &&
        (children ?? []).map((child) => (
          <VariableRow key={child.name} variable={child} depth={depth + 1} />
        ))}
      {expanded && !children && <p className="ml-6 text-xs opacity-50">Loading…</p>}
    </div>
  );
}

export function DebugPanel() {
  const breakpoints = useIdeStore((s) => s.breakpoints);
  const activePath = useIdeStore((s) => s.activePath);
  const workspaceRoot = useIdeStore((s) => s.workspaceRoot);
  const settings = useIdeStore((s) => s.settings);
  const fsKind = useIdeStore((s) => s.fsKind);
  const openFile = useIdeStore((s) => s.openFile);
  const debugStatus = useIdeStore((s) => s.debugStatus);
  const debugFrames = useIdeStore((s) => s.debugFrames);
  const debugSelectedFrameId = useIdeStore((s) => s.debugSelectedFrameId);
  const debugScopes = useIdeStore((s) => s.debugScopes);
  const debugOutput = useIdeStore((s) => s.debugOutput);
  const debugError = useIdeStore((s) => s.debugError);
  const startDebug = useIdeStore((s) => s.startDebug);
  const stopDebug = useIdeStore((s) => s.stopDebug);
  const debugContinue = useIdeStore((s) => s.debugContinue);
  const debugStep = useIdeStore((s) => s.debugStep);
  const selectDebugFrame = useIdeStore((s) => s.selectDebugFrame);
  const clearDebugOutput = useIdeStore((s) => s.clearDebugOutput);
  const appendOutput = useIdeStore((s) => s.appendOutput);
  const setBottom = useIdeStore((s) => s.setBottom);
  const [installing, setInstalling] = useState(false);
  const entries = Object.entries(breakpoints).filter(([, lines]) => lines.length > 0);
  const active = debugStatus === "running" || debugStatus === "stopped" || debugStatus === "starting";
  const stopped = debugStatus === "stopped";

  const installDebugpy = async () => {
    if (!settings.interpreter) return;
    setInstalling(true);
    try {
      const out = await pipInstall(settings.interpreter, "debugpy");
      setBottom("output");
      out.split("\n").forEach((text) => appendOutput({ stream: "stdout", text }));
    } catch (err) {
      setBottom("output");
      appendOutput({ stream: "stderr", text: String(err) });
    } finally {
      setInstalling(false);
    }
  };

  if (fsKind !== "tauri") {
    return (
      <div className="space-y-2 p-3 text-sm opacity-80">
        <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Run &amp; Debug</h2>
        <p>
          The debugpy debugger runs in the desktop build. In the web build you
          can still set breakpoints and <strong>Run</strong> files in-browser
          via Pyodide.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">
        Run &amp; Debug {debugStatus !== "idle" && <span className="normal-case">· {debugStatus}</span>}
      </h2>
      <p className="text-sm opacity-80">
        Click in the editor gutter to set breakpoints, then start debugging
        the active file with debugpy.
      </p>
      <div className="flex flex-wrap gap-1">
        {!active ? (
          <button className={btnCls} disabled={!activePath} onClick={() => void startDebug()}>
            🐞 Debug active file
          </button>
        ) : (
          <>
            <button className={ghostBtn} disabled={!stopped} onClick={() => void debugContinue()} title="Continue">▶</button>
            <button className={ghostBtn} disabled={!stopped} onClick={() => void debugStep("next")} title="Step over">⤵</button>
            <button className={ghostBtn} disabled={!stopped} onClick={() => void debugStep("stepIn")} title="Step into">↓</button>
            <button className={ghostBtn} disabled={!stopped} onClick={() => void debugStep("stepOut")} title="Step out">↑</button>
            <button className={ghostBtn} disabled={debugStatus !== "running"} onClick={() => void debugStep("pause")} title="Pause">⏸</button>
            <button className={ghostBtn} onClick={() => void stopDebug()} title="Stop">⏹ Stop</button>
          </>
        )}
      </div>
      {debugError && (
        <div className="rounded bg-red-500/15 p-2 text-sm">
          <p>{debugError}</p>
          {debugError.includes("debugpy") && settings.interpreter && (
            <button className={`${btnCls} mt-2`} disabled={installing}
              onClick={() => void installDebugpy()}>
              {installing ? "Installing…" : "Install debugpy into selected interpreter"}
            </button>
          )}
        </div>
      )}

      {debugFrames.length > 0 && (
        <>
          <h3 className="text-xs font-semibold uppercase tracking-wider opacity-70">Call stack</h3>
          <div>
            {debugFrames.map((frame) => (
              <button key={frame.id}
                className={`block w-full rounded px-2 py-1 text-left text-sm hover:bg-black/10 dark:hover:bg-white/10 ${
                  frame.id === debugSelectedFrameId ? "bg-amber-500/20 font-medium" : ""
                }`}
                onClick={() => void selectDebugFrame(frame)}>
                {frame.name}
                <span className="block truncate font-mono text-xs opacity-60">
                  {frame.source?.path ? `${basename(frame.source.path)}:${frame.line}` : `line ${frame.line}`}
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {debugScopes.length > 0 && (
        <>
          <h3 className="text-xs font-semibold uppercase tracking-wider opacity-70">Variables</h3>
          <div>
            {debugScopes.map(({ scope, variables }) => (
              <div key={scope.variablesReference} className="mb-2">
                <p className="px-1 text-xs font-semibold opacity-70">{scope.name}</p>
                {variables.length === 0 && <p className="px-1 text-xs opacity-50">(none)</p>}
                {variables.map((variable) => (
                  <VariableRow key={variable.name} variable={variable} depth={0} />
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      <h3 className="text-xs font-semibold uppercase tracking-wider opacity-70">Breakpoints</h3>
      {entries.length === 0 && <p className="text-sm opacity-60">None set.</p>}
      {entries.map(([path, lines]) => (
        <div key={path} className="text-sm">
          <span className="font-medium">{basename(path)}</span>
          {lines.map((line) => (
            <button key={line} className="ml-2 text-red-500 hover:underline"
              onClick={() => void openFile(path).then(() => reveal(line))}>
              ● {line}
            </button>
          ))}
        </div>
      ))}

      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider opacity-70">Debug console</h3>
        <button className="text-xs opacity-60 hover:opacity-100" onClick={clearDebugOutput}>Clear</button>
      </div>
      <div className="min-h-24 flex-1 overflow-auto rounded bg-black/10 p-2 font-mono text-xs dark:bg-white/10">
        {debugOutput.length === 0 && <p className="opacity-50">Program output appears here while debugging.</p>}
        {debugOutput.map((line, i) => (
          <div key={i} className={line.stream === "stderr" ? "text-red-500" : line.stream === "info" ? "opacity-60" : ""}>
            {line.text || " "}
          </div>
        ))}
      </div>

      {activePath && (
        <>
          <h3 className="text-xs font-semibold uppercase tracking-wider opacity-70">Launch configuration</h3>
          <pre className="overflow-auto rounded bg-black/10 p-2 font-mono text-xs dark:bg-white/10">
            {JSON.stringify(buildLaunchConfig(activePath, workspaceRoot, settings.interpreter || "python3"), null, 2)}
          </pre>
        </>
      )}
    </div>
  );
}

/* ---------------- Settings ---------------- */

export function SettingsPanel() {
  const settings = useIdeStore((s) => s.settings);
  const setSettings = useIdeStore((s) => s.setSettings);
  const kb = settings.keybindings;
  const setKb = (key: keyof typeof kb, value: string) =>
    setSettings({ keybindings: { ...kb, [key]: value } });

  return (
    <div className="space-y-3 overflow-auto p-3 text-sm">
      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-70">Settings</h2>
      <label className="block">Theme
        <select className={inputCls} value={settings.theme}
          onChange={(e) => setSettings({ theme: e.target.value as "dark" | "light" })}>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </select>
      </label>
      <label className="block">Font size
        <input type="number" min={10} max={24} className={inputCls} value={settings.fontSize}
          onChange={(e) => setSettings({ fontSize: Number(e.target.value) || 14 })} />
      </label>
      <label className="block">Tab size
        <input type="number" min={2} max={8} className={inputCls} value={settings.tabSize}
          onChange={(e) => setSettings({ tabSize: Number(e.target.value) || 4 })} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={settings.wordWrap}
          onChange={(e) => setSettings({ wordWrap: e.target.checked })} /> Word wrap
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={settings.minimap}
          onChange={(e) => setSettings({ minimap: e.target.checked })} /> Minimap
      </label>
      <h3 className="text-xs font-semibold uppercase tracking-wider opacity-70">Keybindings</h3>
      {(Object.keys(kb) as (keyof typeof kb)[]).map((key) => (
        <label key={key} className="block capitalize">{key}
          <input className={inputCls} value={kb[key]} onChange={(e) => setKb(key, e.target.value)} />
        </label>
      ))}
      <p className="text-xs opacity-60">Format: Ctrl+S, Ctrl+Shift+P, Ctrl+` — changes apply immediately and persist.</p>
    </div>
  );
}

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type {
  BottomPanel,
  DebugStatus,
  FileNode,
  Interpreter,
  LspStatus,
  OpenFile,
  Problem,
  Settings,
  SidebarPanel,
} from "../types";
import { DEMO_ROOT, isTauri, makeFs, type WorkspaceFs } from "../lib/filesystem";
import { basename, flattenFiles, joinPath, languageFor } from "../lib/utils";
import {
  checkDebugpy,
  checkSyntax,
  detectInterpreters,
  gitBranch,
  runPythonFile,
  startDapTransport,
  startLspTransport,
} from "../lib/backend";
import type { MessageTransport } from "../lib/protocol";
import { LspClient, uriToPath, type LspDiagnostic } from "../modules/lsp";
import {
  buildLaunchConfig,
  DapClient,
  type DapScope,
  type DapStackFrame,
  type DapVariable,
  type ExitedEvent,
  type OutputEvent as DapOutputEvent,
  type StoppedEvent,
} from "../modules/debugger";

let fs: WorkspaceFs = makeFs(DEMO_ROOT);
export function currentFs(): WorkspaceFs {
  return fs;
}

/* Live protocol sessions (not serialisable — kept outside Zustand state). */
let lspClient: LspClient | null = null;
let lspTransport: MessageTransport | null = null;
let dapClient: DapClient | null = null;
let dapTransport: MessageTransport | null = null;
const changeTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Bridge consumed by the Monaco providers (src/lib/monaco.ts). Returns
 * null/empty when Pyright is not running so providers fall back to the
 * built-in keyword/builtin assistance.
 */
export const lspBridge = {
  isReady: () => lspClient?.ready ?? false,
  completion: (path: string, line: number, column: number) =>
    lspClient?.ready ? lspClient.completion(path, line, column) : Promise.resolve([]),
  hover: (path: string, line: number, column: number) =>
    lspClient?.ready ? lspClient.hover(path, line, column) : Promise.resolve(null),
  definition: (path: string, line: number, column: number) =>
    lspClient?.ready ? lspClient.definition(path, line, column) : Promise.resolve([]),
  references: (path: string, line: number, column: number) =>
    lspClient?.ready ? lspClient.references(path, line, column) : Promise.resolve([]),
};

export interface OutputLine {
  stream: "stdout" | "stderr" | "info";
  text: string;
}

export interface DebugScopeVariables {
  scope: DapScope;
  variables: DapVariable[];
}

interface IdeState {
  workspaceRoot: string;
  fsKind: "tauri" | "demo";
  tree: FileNode[];
  openFiles: OpenFile[];
  activePath: string | null;
  sidebar: SidebarPanel;
  bottom: BottomPanel;
  bottomVisible: boolean;
  output: OutputLine[];
  problems: Problem[];
  cursor: { line: number; column: number };
  settings: Settings;
  recents: string[];
  breakpoints: Record<string, number[]>;
  branch: string;
  interpreters: Interpreter[];
  running: boolean;
  notice: string;
  /** Pyright LSP */
  lspStatus: LspStatus;
  lspDetail: string;
  lspDiagnostics: Record<string, LspDiagnostic[]>;
  /** debugpy DAP */
  debugStatus: DebugStatus;
  debugThreadId: number | null;
  debugFrames: DapStackFrame[];
  debugSelectedFrameId: number | null;
  debugScopes: DebugScopeVariables[];
  debugVariables: Record<number, DapVariable[]>;
  debugCurrentPath: string | null;
  debugCurrentLine: number | null;
  debugOutput: OutputLine[];
  debugError: string;

  init: () => Promise<void>;
  openWorkspace: (root: string) => Promise<void>;
  refreshTree: () => Promise<void>;
  openFile: (path: string, line?: number) => Promise<void>;
  closeFile: (path: string) => void;
  setActive: (path: string) => void;
  updateContent: (path: string, content: string) => void;
  saveFile: (path: string) => Promise<void>;
  saveActive: () => Promise<void>;
  createEntry: (parent: string, name: string, isDir: boolean) => Promise<void>;
  renameEntry: (path: string, newName: string) => Promise<void>;
  deleteEntry: (path: string) => Promise<void>;
  runActive: () => Promise<void>;
  appendOutput: (line: OutputLine) => void;
  clearOutput: () => void;
  setProblems: (problems: Problem[]) => void;
  setCursor: (line: number, column: number) => void;
  setSidebar: (panel: SidebarPanel) => void;
  setBottom: (panel: BottomPanel) => void;
  toggleBottom: () => void;
  setSettings: (patch: Partial<Settings>) => void;
  toggleBreakpoint: (path: string, line: number) => void;
  setNotice: (notice: string) => void;
  refreshEnvironment: () => Promise<void>;
  startLsp: () => Promise<void>;
  stopLsp: () => Promise<void>;
  startDebug: () => Promise<void>;
  stopDebug: () => Promise<void>;
  debugContinue: () => Promise<void>;
  debugStep: (kind: "next" | "stepIn" | "stepOut" | "pause") => Promise<void>;
  selectDebugFrame: (frame: DapStackFrame) => Promise<void>;
  loadDebugVariables: (variablesReference: number) => Promise<void>;
  clearDebugOutput: () => void;
}

const defaultSettings: Settings = {
  theme: "dark",
  fontSize: 14,
  tabSize: 4,
  wordWrap: false,
  minimap: true,
  interpreter: "",
  keybindings: { save: "Ctrl+S", run: "Ctrl+Enter", palette: "Ctrl+Shift+P", terminal: "Ctrl+`" },
};

function revealLine(line: number): void {
  if (typeof window === "undefined") return;
  setTimeout(
    () => window.dispatchEvent(new CustomEvent("pyforge:reveal", { detail: { line } })),
    60,
  );
}

export const useIdeStore = create<IdeState>()(
  persist(
    (set, get) => ({
      workspaceRoot: isTauri() ? "" : DEMO_ROOT,
      fsKind: isTauri() ? "tauri" : "demo",
      tree: [],
      openFiles: [],
      activePath: null,
      sidebar: "explorer",
      bottom: "terminal",
      bottomVisible: true,
      output: [],
      problems: [],
      cursor: { line: 1, column: 1 },
      settings: defaultSettings,
      recents: [],
      breakpoints: {},
      branch: "",
      interpreters: [],
      running: false,
      notice: "",
      lspStatus: "off",
      lspDetail: "",
      lspDiagnostics: {},
      debugStatus: "idle",
      debugThreadId: null,
      debugFrames: [],
      debugSelectedFrameId: null,
      debugScopes: [],
      debugVariables: {},
      debugCurrentPath: null,
      debugCurrentLine: null,
      debugOutput: [],
      debugError: "",

      init: async () => {
        const root = get().workspaceRoot || (isTauri() ? "" : DEMO_ROOT);
        if (!root) return;
        await get().openWorkspace(root);
        // Restore previously open tabs (paths were persisted).
        const persisted = (get() as unknown as { _openPaths?: string[] })._openPaths ?? [];
        for (const p of persisted) {
          try {
            await get().openFile(p);
          } catch {
            /* file moved/deleted since last session */
          }
        }
        if (get().openFiles.length === 0 && !isTauri()) {
          await get().openFile(joinPath(DEMO_ROOT, "main.py"));
        }
      },

      openWorkspace: async (root) => {
        fs = makeFs(root);
        set({
          workspaceRoot: fs.root,
          fsKind: fs.kind,
          openFiles: [],
          activePath: null,
          problems: [],
          lspDiagnostics: {},
          recents: [fs.root, ...get().recents.filter((r) => r !== fs.root)].slice(0, 8),
        });
        await get().refreshTree();
        await get().refreshEnvironment();
        // Pyright analyses the workspace; it never executes workspace code.
        void get().startLsp();
      },

      refreshTree: async () => {
        try {
          set({ tree: await fs.tree() });
        } catch (err) {
          get().setNotice(`Could not read workspace: ${String(err)}`);
        }
      },

      openFile: async (path) => {
        const existing = get().openFiles.find((f) => f.path === path);
        if (existing) {
          set({ activePath: path });
          return;
        }
        const content = await fs.read(path);
        const file: OpenFile = {
          path,
          name: basename(path),
          content,
          savedContent: content,
          language: languageFor(path),
        };
        set({ openFiles: [...get().openFiles, file], activePath: path });
        if (lspClient?.ready && file.language === "python" && !lspClient.isOpen(path)) {
          lspClient.didOpen(path, content);
        }
      },

      closeFile: (path) => {
        if (lspClient?.ready && lspClient.isOpen(path)) lspClient.didClose(path);
        const files = get().openFiles.filter((f) => f.path !== path);
        const active =
          get().activePath === path ? (files[files.length - 1]?.path ?? null) : get().activePath;
        set({ openFiles: files, activePath: active });
      },

      setActive: (path) => set({ activePath: path }),

      updateContent: (path, content) => {
        set({
          openFiles: get().openFiles.map((f) => (f.path === path ? { ...f, content } : f)),
        });
        if (lspClient?.ready && languageFor(path) === "python") {
          const existing = changeTimers.get(path);
          if (existing) clearTimeout(existing);
          changeTimers.set(
            path,
            setTimeout(() => {
              changeTimers.delete(path);
              if (!lspClient?.ready) return;
              if (lspClient.isOpen(path)) lspClient.didChange(path, content);
              else lspClient.didOpen(path, content);
            }, 250),
          );
        }
      },

      saveFile: async (path) => {
        const file = get().openFiles.find((f) => f.path === path);
        if (!file) return;
        await fs.write(path, file.content);
        set({
          openFiles: get().openFiles.map((f) =>
            f.path === path ? { ...f, savedContent: f.content } : f,
          ),
        });
        if (file.language === "python") {
          if (lspClient?.ready) {
            if (!lspClient.isOpen(path)) lspClient.didOpen(path, file.content);
            lspClient.didSave(path);
          } else if (isTauri()) {
            // Fallback diagnostics when Pyright is unavailable.
            const problems = await checkSyntax(get().settings.interpreter, path).catch(
              () => [],
            );
            set({
              problems: [
                ...get().problems.filter(
                  (p) => !(p.path === path && p.source === "py_compile"),
                ),
                ...problems,
              ],
            });
          }
        }
      },

      saveActive: async () => {
        const active = get().activePath;
        if (active) await get().saveFile(active);
      },

      createEntry: async (parent, name, isDir) => {
        const path = joinPath(parent, name);
        if (isDir) await fs.createDir(path);
        else await fs.createFile(path);
        await get().refreshTree();
        if (!isDir) await get().openFile(path);
      },

      renameEntry: async (path, newName) => {
        const parent = path.slice(0, path.length - basename(path).length - 1) || "/";
        const to = joinPath(parent, newName);
        await fs.rename(path, to);
        const open = get().openFiles.find((f) => f.path === path);
        if (lspClient?.ready && open?.language === "python") {
          if (lspClient.isOpen(path)) lspClient.didClose(path);
          lspClient.didOpen(to, open.content);
        }
        set({
          openFiles: get().openFiles.map((f) =>
            f.path === path ? { ...f, path: to, name: newName } : f,
          ),
          activePath: get().activePath === path ? to : get().activePath,
        });
        await get().refreshTree();
      },

      deleteEntry: async (path) => {
        await fs.remove(path);
        get().closeFile(path);
        await get().refreshTree();
      },

      runActive: async () => {
        const { activePath, settings, workspaceRoot } = get();
        if (!activePath) return;
        await get().saveFile(activePath);
        set({ bottom: "output", bottomVisible: true, running: true });
        const onLine = (stream: "stdout" | "stderr" | "info", text: string) =>
          get().appendOutput({ stream, text });
        try {
          if (!isTauri()) {
            // Web build: execute in-browser via Pyodide (loaded on demand).
            onLine("info", `$ python ${basename(activePath)}  (Pyodide, in-browser)`);
            const { runPythonInBrowser } = await import("../lib/pyodide");
            const files: Record<string, string> = {};
            for (const node of flattenFiles(get().tree)) {
              try {
                files[node.path] = await fs.read(node.path);
              } catch {
                /* unreadable file — skip */
              }
            }
            // Unsaved buffers win over disk copies.
            for (const f of get().openFiles) files[f.path] = f.content;
            await runPythonInBrowser({
              files,
              workspaceRoot,
              entryPath: activePath,
              onLine,
            });
            onLine("info", "[finished]");
          } else {
            onLine(
              "info",
              `$ ${settings.interpreter || "python3"} ${basename(activePath)}`,
            );
            await runPythonFile(settings.interpreter || "python3", activePath, workspaceRoot, {
              onLine: (stream, line) => onLine(stream, line),
              onExit: (code) => {
                onLine(
                  "info",
                  code === null ? "[finished]" : `[process exited with code ${code}]`,
                );
                set({ running: false });
              },
            });
            return; // running cleared by onExit
          }
        } catch (err) {
          onLine("stderr", err instanceof Error ? err.message : String(err));
        }
        set({ running: false });
      },

      appendOutput: (line) => set({ output: [...get().output.slice(-999), line] }),
      clearOutput: () => set({ output: [] }),
      setProblems: (problems) => set({ problems }),
      setCursor: (line, column) => set({ cursor: { line, column } }),
      setSidebar: (sidebar) => set({ sidebar }),
      setBottom: (bottom) => set({ bottom, bottomVisible: true }),
      toggleBottom: () => set({ bottomVisible: !get().bottomVisible }),
      setSettings: (patch) => {
        const previousInterpreter = get().settings.interpreter;
        set({ settings: { ...get().settings, ...patch } });
        if (
          patch.interpreter !== undefined &&
          patch.interpreter !== previousInterpreter &&
          isTauri() &&
          get().workspaceRoot &&
          (get().lspStatus === "ready" || get().lspStatus === "starting")
        ) {
          // Pyright resolves imports against the interpreter — restart it.
          void get().startLsp();
        }
      },
      toggleBreakpoint: (path, line) => {
        const current = get().breakpoints[path] ?? [];
        const next = current.includes(line)
          ? current.filter((l) => l !== line)
          : [...current, line].sort((a, b) => a - b);
        set({ breakpoints: { ...get().breakpoints, [path]: next } });
        if (dapClient && get().debugStatus !== "idle" && get().debugStatus !== "terminated") {
          void dapClient
            .setBreakpoints(path, next)
            .catch((err: unknown) => get().setNotice(String(err)));
        }
      },
      setNotice: (notice) => set({ notice }),

      refreshEnvironment: async () => {
        const root = get().workspaceRoot;
        if (!root || !isTauri()) return;
        const [interpreters, branch] = await Promise.all([
          detectInterpreters(root).catch(() => []),
          gitBranch(root),
        ]);
        set({ interpreters, branch });
        if (!get().settings.interpreter && interpreters.length > 0) {
          const preferred = interpreters.find((i) => i.source === "venv") ?? interpreters[0];
          get().setSettings({ interpreter: preferred.path });
        }
      },

      /* ---------------- Pyright LSP ---------------- */

      startLsp: async () => {
        const root = get().workspaceRoot;
        if (!isTauri() || !root) {
          set({
            lspStatus: "unavailable",
            lspDetail: "Pyright LSP runs in the desktop build.",
          });
          return;
        }
        await get().stopLsp();
        set({ lspStatus: "starting", lspDetail: "Starting pyright-langserver…" });
        try {
          lspTransport = await startLspTransport(root, get().settings.interpreter);
          const client = new LspClient(lspTransport);
          lspClient = client;
          client.onDiagnostics((uri, problems, raw) => {
            const path = uriToPath(uri);
            set({
              lspDiagnostics: { ...get().lspDiagnostics, [path]: raw },
              problems: [
                ...get().problems.filter(
                  (p) => !(p.path === path && p.source !== "py_compile"),
                ),
                ...problems,
              ],
            });
          });
          lspTransport.onClose(() => {
            if (lspClient === client) {
              lspClient = null;
              set({
                lspStatus: "error",
                lspDetail: "Pyright exited. Built-in assistance is active.",
              });
            }
          });
          await client.start({
            workspaceRoot: root,
            interpreterPath: get().settings.interpreter || undefined,
          });
          for (const file of get().openFiles) {
            if (file.language === "python") client.didOpen(file.path, file.content);
          }
          set({ lspStatus: "ready", lspDetail: "Pyright connected" });
        } catch (err) {
          lspClient = null;
          const detail = err instanceof Error ? err.message : String(err);
          set({
            lspStatus: detail.includes("not found") ? "unavailable" : "error",
            lspDetail: detail,
          });
          await Promise.resolve(lspTransport?.close()).catch(() => undefined);
          lspTransport = null;
        }
      },

      stopLsp: async () => {
        const client = lspClient;
        const transport = lspTransport;
        lspClient = null;
        lspTransport = null;
        if (client) await client.stop().catch(() => undefined);
        if (transport) await Promise.resolve(transport.close()).catch(() => undefined);
        if (get().lspStatus !== "unavailable") {
          set({ lspStatus: "off", lspDetail: "" });
        }
      },

      /* ---------------- debugpy DAP ---------------- */

      startDebug: async () => {
        const { activePath, settings, workspaceRoot, breakpoints } = get();
        if (!isTauri()) {
          set({ debugError: "The debugger needs the desktop build (debugpy)." });
          return;
        }
        if (!activePath || languageFor(activePath) !== "python") {
          set({ debugError: "Open a Python file to debug." });
          return;
        }
        const interpreter = settings.interpreter || "python3";
        await get().stopDebug();
        set({
          debugStatus: "starting",
          debugError: "",
          debugFrames: [],
          debugScopes: [],
          debugVariables: {},
          debugCurrentPath: null,
          debugCurrentLine: null,
          sidebar: "debug",
        });
        try {
          const status = await checkDebugpy(interpreter);
          if (!status.available) {
            set({
              debugStatus: "idle",
              debugError: `${status.detail} Use “Install debugpy” below.`,
            });
            return;
          }
          await get().saveFile(activePath);
          dapTransport = await startDapTransport(interpreter, workspaceRoot);
          const client = new DapClient(dapTransport);
          dapClient = client;

          client.on<StoppedEvent>("stopped", (body) => {
            void handleStopped(get, set, client, body);
          });
          client.on("continued", () => {
            set({ debugStatus: "running", debugCurrentPath: null, debugCurrentLine: null });
          });
          client.on<DapOutputEvent>("output", (body) => {
            if (body.category === "telemetry") return;
            const stream = body.category === "stderr" ? "stderr" : "stdout";
            const lines = body.output.replace(/\n$/, "").split("\n");
            set({
              debugOutput: [
                ...get().debugOutput.slice(-999),
                ...lines.map((text) => ({ stream, text }) as OutputLine),
              ],
            });
          });
          const finish = (message: string) => {
            if (dapClient !== client) return;
            dapClient = null;
            set({
              debugStatus: "terminated",
              debugCurrentPath: null,
              debugCurrentLine: null,
              debugOutput: [
                ...get().debugOutput,
                { stream: "info", text: message } as OutputLine,
              ],
            });
            void Promise.resolve(dapTransport?.close()).catch(() => undefined);
            dapTransport = null;
          };
          client.on<ExitedEvent>("exited", (body) =>
            finish(`[debuggee exited with code ${body.exitCode}]`),
          );
          client.on("terminated", () => finish("[debug session terminated]"));
          dapTransport.onClose(() => {
            if (dapClient === client && get().debugStatus !== "terminated") {
              finish("[debug adapter closed]");
            }
          });

          await client.initialize();
          const config = buildLaunchConfig(activePath, workspaceRoot, interpreter);
          await client.launchAndConfigure(config, breakpoints);
          if (get().debugStatus === "starting") set({ debugStatus: "running" });
        } catch (err) {
          dapClient = null;
          await Promise.resolve(dapTransport?.close()).catch(() => undefined);
          dapTransport = null;
          set({
            debugStatus: "idle",
            debugError: err instanceof Error ? err.message : String(err),
          });
        }
      },

      stopDebug: async () => {
        const client = dapClient;
        const transport = dapTransport;
        dapClient = null;
        dapTransport = null;
        if (client) await client.disconnect().catch(() => undefined);
        if (transport) await Promise.resolve(transport.close()).catch(() => undefined);
        set({
          debugStatus: "idle",
          debugThreadId: null,
          debugFrames: [],
          debugScopes: [],
          debugSelectedFrameId: null,
          debugCurrentPath: null,
          debugCurrentLine: null,
        });
      },

      debugContinue: async () => {
        const threadId = get().debugThreadId;
        if (!dapClient || threadId === null) return;
        set({ debugStatus: "running", debugCurrentPath: null, debugCurrentLine: null });
        await dapClient
          .continue_(threadId)
          .catch((err: unknown) => set({ debugError: String(err) }));
      },

      debugStep: async (kind) => {
        if (!dapClient) return;
        let threadId = get().debugThreadId;
        if (threadId === null) {
          const threads = await dapClient.threads().catch(() => []);
          threadId = threads[0]?.id ?? null;
          if (threadId !== null) set({ debugThreadId: threadId });
        }
        if (threadId === null) return;
        if (kind !== "pause") {
          set({ debugStatus: "running", debugCurrentPath: null, debugCurrentLine: null });
        }
        await dapClient[kind](threadId).catch((err: unknown) =>
          set({ debugError: String(err) }),
        );
      },

      selectDebugFrame: async (frame) => {
        set({ debugSelectedFrameId: frame.id });
        if (frame.source?.path) {
          set({ debugCurrentPath: frame.source.path, debugCurrentLine: frame.line });
          await get().openFile(frame.source.path).catch(() => undefined);
          revealLine(frame.line);
        }
        if (!dapClient) return;
        try {
          const scopes = await dapClient.scopes(frame.id);
          const withVariables: DebugScopeVariables[] = [];
          for (const scope of scopes) {
            const variables = scope.expensive
              ? []
              : await dapClient.variables(scope.variablesReference).catch(() => []);
            withVariables.push({ scope, variables });
          }
          set({ debugScopes: withVariables });
        } catch (err) {
          set({ debugError: String(err) });
        }
      },

      loadDebugVariables: async (variablesReference) => {
        if (!dapClient || get().debugVariables[variablesReference]) return;
        const variables = await dapClient
          .variables(variablesReference)
          .catch(() => [] as DapVariable[]);
        set({
          debugVariables: { ...get().debugVariables, [variablesReference]: variables },
        });
      },

      clearDebugOutput: () => set({ debugOutput: [] }),
    }),
    {
      name: "pyforge-state-v1",
      partialize: (state) =>
        ({
          settings: state.settings,
          recents: state.recents,
          workspaceRoot: state.workspaceRoot,
          breakpoints: state.breakpoints,
          _openPaths: state.openFiles.map((f) => f.path),
        }) as unknown as IdeState,
    },
  ),
);

type Get = () => IdeState;
type Set = (patch: Partial<IdeState>) => void;

async function handleStopped(
  get: Get,
  set: Set,
  client: DapClient,
  body: StoppedEvent,
): Promise<void> {
  let threadId = body.threadId ?? get().debugThreadId;
  if (threadId === null || threadId === undefined) {
    const threads = await client.threads().catch(() => []);
    threadId = threads[0]?.id ?? null;
  }
  set({ debugStatus: "stopped", debugThreadId: threadId, sidebar: "debug" });
  if (threadId === null || threadId === undefined) return;
  try {
    const frames = await client.stackTrace(threadId);
    set({ debugFrames: frames, debugVariables: {} });
    const top = frames.find((f) => f.source?.path) ?? frames[0];
    if (top) await get().selectDebugFrame(top);
  } catch (err) {
    set({ debugError: String(err) });
  }
}

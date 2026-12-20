import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { GitFileStatus, Interpreter, PipPackage, Problem, ToolStatus } from "../types";
import { isTauri } from "./filesystem";
import type { MessageTransport } from "./protocol";

/**
 * Typed wrappers over the Rust command surface. Every process invocation on
 * the Rust side uses argument arrays (never a shell string), and nothing here
 * runs until the user explicitly asks.
 */

export interface RunHandlers {
  onLine: (stream: "stdout" | "stderr", line: string) => void;
  onExit: (code: number | null) => void;
}

export async function runPythonFile(
  interpreter: string,
  file: string,
  cwd: string,
  handlers: RunHandlers,
): Promise<void> {
  if (!isTauri()) {
    handlers.onLine(
      "stderr",
      "Web build: use Run (Pyodide) — native execution needs the desktop build.",
    );
    handlers.onExit(null);
    return;
  }
  const unlistenLine = await listen<{ stream: "stdout" | "stderr"; line: string }>(
    "python-output",
    (e) => handlers.onLine(e.payload.stream, e.payload.line),
  );
  const unlistenExit = await listen<{ code: number | null }>("python-exit", (e) => {
    handlers.onExit(e.payload.code);
    unlistenLine();
    unlistenExit();
  });
  try {
    await invoke("run_python", { interpreter, file, cwd });
  } catch (err) {
    unlistenLine();
    unlistenExit();
    throw err;
  }
}

export async function detectInterpreters(workspace: string): Promise<Interpreter[]> {
  if (!isTauri()) return [];
  return invoke<Interpreter[]>("detect_interpreters", { workspace });
}

export async function createVenv(interpreter: string, workspace: string): Promise<string> {
  return invoke<string>("create_venv", { interpreter, workspace });
}

export async function pipList(interpreter: string): Promise<PipPackage[]> {
  if (!isTauri()) return [];
  return invoke<PipPackage[]>("pip_list", { interpreter });
}

export async function pipInstall(interpreter: string, spec: string): Promise<string> {
  return invoke<string>("pip_install", { interpreter, spec });
}

export async function pipUninstall(interpreter: string, name: string): Promise<string> {
  return invoke<string>("pip_uninstall", { interpreter, name });
}

/** Real syntax check via `python -m py_compile` on the saved file. */
export async function checkSyntax(interpreter: string, file: string): Promise<Problem[]> {
  if (!isTauri() || !interpreter) return [];
  return invoke<Problem[]>("check_python_syntax", { interpreter, file });
}

export async function gitBranch(workspace: string): Promise<string> {
  if (!isTauri()) return "";
  return invoke<string>("git_branch", { workspace }).catch(() => "");
}

export async function gitStatus(workspace: string): Promise<GitFileStatus[]> {
  if (!isTauri()) return [];
  return invoke<GitFileStatus[]>("git_status", { workspace });
}

export async function gitDiff(workspace: string, path: string): Promise<string> {
  return invoke<string>("git_diff", { workspace, path });
}

export async function gitStage(workspace: string, path: string): Promise<void> {
  await invoke("git_stage", { workspace, path });
}

export async function gitCommit(workspace: string, message: string): Promise<string> {
  return invoke<string>("git_commit", { workspace, message });
}

export async function checkPyright(
  workspace?: string,
  interpreter?: string,
): Promise<ToolStatus> {
  if (!isTauri())
    return {
      available: false,
      version: null,
      detail: "Pyright LSP needs the desktop build (it spawns pyright-langserver).",
    };
  return invoke<ToolStatus>("check_pyright", {
    workspace: workspace || null,
    interpreter: interpreter || null,
  });
}

export async function checkDebugpy(interpreter: string): Promise<ToolStatus> {
  if (!isTauri())
    return {
      available: false,
      version: null,
      detail: "The debugpy debugger needs the desktop build.",
    };
  return invoke<ToolStatus>("check_debugpy", { interpreter });
}

/* ---------------- LSP / DAP process bridges ----------------
 * The Rust side spawns the server/adapter, does Content-Length framing on
 * its stdio pipes, and exchanges whole JSON messages with us:
 *   frontend → Rust:  invoke("<kind>_send", { message: "<json>" })
 *   Rust → frontend:  "<kind>-message" events (JSON string),
 *                     "<kind>-closed" when the process exits,
 *                     "<kind>-stderr" lines for diagnostics.
 */

type ProtocolKind = "lsp" | "dap";

async function protocolTransport(
  kind: ProtocolKind,
  start: () => Promise<string>,
): Promise<MessageTransport> {
  const messageHandlers = new Set<(message: unknown) => void>();
  const closeHandlers = new Set<() => void>();
  const unlistenMessage = await listen<string>(`${kind}-message`, (e) => {
    try {
      const parsed = JSON.parse(e.payload) as unknown;
      messageHandlers.forEach((h) => h(parsed));
    } catch {
      /* ignore malformed frames; Rust framing should prevent them */
    }
  });
  const unlistenClosed = await listen(`${kind}-closed`, () => {
    closeHandlers.forEach((h) => h());
  });
  try {
    await start();
  } catch (err) {
    unlistenMessage();
    unlistenClosed();
    throw err;
  }
  return {
    send: async (message) => {
      await invoke(`${kind}_send`, { message: JSON.stringify(message) });
    },
    onMessage: (handler) => {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onClose: (handler) => {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    close: async () => {
      unlistenMessage();
      unlistenClosed();
      await invoke(`${kind}_stop`).catch(() => undefined);
    },
  };
}

/** Spawn pyright-langserver (resolved by Rust) and return its transport. */
export async function startLspTransport(
  workspace: string,
  interpreter: string,
): Promise<MessageTransport> {
  return protocolTransport("lsp", () =>
    invoke<string>("lsp_start", { workspace, interpreter: interpreter || null }),
  );
}

/** Spawn `<interpreter> -m debugpy.adapter` and return its transport. */
export async function startDapTransport(
  interpreter: string,
  cwd: string,
): Promise<MessageTransport> {
  return protocolTransport("dap", () =>
    invoke<string>("dap_start", { interpreter, cwd }),
  );
}

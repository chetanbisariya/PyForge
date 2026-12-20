export interface FileNode {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileNode[];
}

export interface OpenFile {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  language: string;
}

export interface Interpreter {
  path: string;
  version: string;
  source: string; // "venv" | "system" | "py-launcher"
}

export interface SearchHit {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface GitFileStatus {
  status: string;
  path: string;
}

export interface Problem {
  path: string;
  line: number;
  column: number;
  message: string;
  severity: "error" | "warning" | "info";
  source: string;
}

export interface PipPackage {
  name: string;
  version: string;
}

export interface ToolStatus {
  available: boolean;
  version: string | null;
  detail: string;
}

export interface Keybindings {
  save: string;
  run: string;
  palette: string;
  terminal: string;
}

export interface Settings {
  theme: "dark" | "light";
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  interpreter: string;
  keybindings: Keybindings;
}

export type SidebarPanel = "explorer" | "search" | "git" | "python" | "debug" | "settings";
export type BottomPanel = "terminal" | "output" | "problems";

/** Pyright LSP session state, shown in the status bar / Python panel. */
export type LspStatus = "off" | "starting" | "ready" | "unavailable" | "error";

/** debugpy DAP session state, shown in the Debug panel / status bar. */
export type DebugStatus = "idle" | "starting" | "running" | "stopped" | "terminated";

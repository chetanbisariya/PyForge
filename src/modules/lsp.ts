import { JsonRpcClient, type MessageTransport } from "../lib/protocol";
import type { Problem } from "../types";

/**
 * Pyright Language Server Protocol client.
 *
 * Pure TypeScript: it talks to a MessageTransport (Tauri bridge on desktop,
 * Node stdio in the smoke tests) and knows nothing about Monaco or Tauri.
 * Monaco-facing conversion lives in src/lib/monaco.ts using the plain
 * mapping helpers exported here, which are unit-tested.
 */

/* ---------------- LSP wire types (subset we use) ---------------- */

export interface LspPosition {
  line: number; // 0-based
  character: number; // 0-based
}
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
export interface LspDiagnostic {
  range: LspRange;
  severity?: number; // 1 Error, 2 Warning, 3 Information, 4 Hint
  code?: string | number;
  source?: string;
  message: string;
}
export interface LspLocation {
  uri: string;
  range: LspRange;
}
export interface LspLocationLink {
  targetUri: string;
  targetRange: LspRange;
  targetSelectionRange?: LspRange;
}
interface LspMarkupContent {
  kind: string;
  value: string;
}
interface LspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | LspMarkupContent;
  insertText?: string;
  insertTextFormat?: number; // 1 plain, 2 snippet
  filterText?: string;
  sortText?: string;
  textEdit?: { range: LspRange; newText: string };
}
interface LspCompletionList {
  isIncomplete: boolean;
  items: LspCompletionItem[];
}
interface LspHover {
  contents: string | LspMarkupContent | (string | { language: string; value: string })[];
  range?: LspRange;
}

/* ---------------- Plain, Monaco-free result types ---------------- */

/** 1-based range, matching Monaco's IRange shape. */
export interface PlainRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}
export interface CompletionEntry {
  label: string;
  kind: number; // LSP CompletionItemKind
  detail?: string;
  documentation?: string;
  insertText: string;
  isSnippet: boolean;
  filterText?: string;
  sortText?: string;
  range?: PlainRange;
}
export interface HoverEntry {
  markdown: string;
  range?: PlainRange;
}
export interface LocationEntry {
  path: string;
  range: PlainRange;
}

/* ---------------- URI helpers ---------------- */

export function pathToUri(path: string): string {
  const norm = path.replace(/\\/g, "/");
  const withSlash = norm.startsWith("/") ? norm : `/${norm}`;
  const encoded = withSlash
    .split("/")
    .map((segment) =>
      // Keep a Windows drive letter's colon unescaped: file:///C:/proj
      /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment),
    )
    .join("/");
  return `file://${encoded}`;
}

export function uriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  let rest = uri.slice("file://".length);
  // file://host/path — drop a non-empty authority (localhost or empty only expected).
  if (!rest.startsWith("/")) {
    const slash = rest.indexOf("/");
    rest = slash === -1 ? "/" : rest.slice(slash);
  }
  const decoded = rest.split("/").map(decodeURIComponent).join("/");
  // /C:/proj on Windows → C:/proj
  return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
}

/* ---------------- Mapping helpers (unit-tested) ---------------- */

export function toPlainRange(range: LspRange): PlainRange {
  return {
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
  };
}

export function diagnosticToProblem(uri: string, d: LspDiagnostic): Problem {
  return {
    path: uriToPath(uri),
    line: d.range.start.line + 1,
    column: d.range.start.character + 1,
    message: d.code !== undefined ? `${d.message} (${d.code})` : d.message,
    severity: d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info",
    source: d.source ?? "pyright",
  };
}

function markupToString(value: string | LspMarkupContent | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : value.value;
}

export function completionToEntry(item: LspCompletionItem): CompletionEntry {
  return {
    label: item.label,
    kind: item.kind ?? 1,
    detail: item.detail,
    documentation: markupToString(item.documentation),
    insertText: item.textEdit?.newText ?? item.insertText ?? item.label,
    isSnippet: item.insertTextFormat === 2,
    filterText: item.filterText,
    sortText: item.sortText,
    range: item.textEdit ? toPlainRange(item.textEdit.range) : undefined,
  };
}

export function hoverToEntry(hover: LspHover | null): HoverEntry | null {
  if (!hover) return null;
  const parts: string[] = [];
  const contents = Array.isArray(hover.contents) ? hover.contents : [hover.contents];
  for (const part of contents) {
    if (typeof part === "string") parts.push(part);
    else if ("language" in part) parts.push("```" + part.language + "\n" + part.value + "\n```");
    else parts.push(part.value);
  }
  const markdown = parts.filter(Boolean).join("\n\n");
  if (!markdown) return null;
  return { markdown, range: hover.range ? toPlainRange(hover.range) : undefined };
}

export function locationsToEntries(
  result: LspLocation | LspLocation[] | LspLocationLink[] | null,
): LocationEntry[] {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  return list.map((loc) =>
    "targetUri" in loc
      ? {
          path: uriToPath(loc.targetUri),
          range: toPlainRange(loc.targetSelectionRange ?? loc.targetRange),
        }
      : { path: uriToPath(loc.uri), range: toPlainRange(loc.range) },
  );
}

/* ---------------- Client ---------------- */

export interface LspStartOptions {
  workspaceRoot: string;
  /** Selected interpreter; passed to Pyright so imports resolve against it. */
  interpreterPath?: string;
}

interface PublishDiagnosticsParams {
  uri: string;
  diagnostics: LspDiagnostic[];
}

export class LspClient {
  private rpc: JsonRpcClient;
  private versions = new Map<string, number>();
  private diagnosticsHandler:
    | ((uri: string, problems: Problem[], raw: LspDiagnostic[]) => void)
    | null = null;
  private options: LspStartOptions | null = null;
  ready = false;

  constructor(transport: MessageTransport) {
    this.rpc = new JsonRpcClient(transport);
    this.rpc.onNotification<PublishDiagnosticsParams>(
      "textDocument/publishDiagnostics",
      (params) => {
        this.diagnosticsHandler?.(
          params.uri,
          params.diagnostics.map((d) => diagnosticToProblem(params.uri, d)),
          params.diagnostics,
        );
      },
    );
    // Pyright asks for configuration; answer with interpreter settings.
    this.rpc.onServerRequest<{ items: { section?: string }[] }>(
      "workspace/configuration",
      (params) => params.items.map(() => this.settings()),
    );
    this.rpc.onServerRequest("window/workDoneProgress/create", () => null);
    this.rpc.onServerRequest("client/registerCapability", () => null);
    this.rpc.onServerRequest("client/unregisterCapability", () => null);
  }

  private settings(): Record<string, unknown> {
    const interpreter = this.options?.interpreterPath;
    return {
      python: {
        pythonPath: interpreter || undefined,
        analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true },
      },
      pyright: { disableOrganizeImports: false },
    };
  }

  async start(options: LspStartOptions): Promise<void> {
    this.options = options;
    const rootUri = pathToUri(options.workspaceRoot);
    await this.rpc.request("initialize", {
      processId: null,
      rootUri,
      workspaceFolders: [
        { uri: rootUri, name: options.workspaceRoot.split(/[\\/]/).pop() ?? "workspace" },
      ],
      capabilities: {
        workspace: { configuration: true, workspaceFolders: true },
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: { relatedInformation: true },
          completion: {
            completionItem: {
              snippetSupport: true,
              documentationFormat: ["markdown", "plaintext"],
            },
          },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: true },
          references: {},
        },
        window: { workDoneProgress: true },
      },
      initializationOptions: this.settings(),
    });
    this.rpc.notify("initialized", {});
    this.rpc.notify("workspace/didChangeConfiguration", { settings: this.settings() });
    this.ready = true;
  }

  onDiagnostics(
    handler: (uri: string, problems: Problem[], raw: LspDiagnostic[]) => void,
  ): void {
    this.diagnosticsHandler = handler;
  }

  didOpen(path: string, content: string, languageId = "python"): void {
    const uri = pathToUri(path);
    this.versions.set(uri, 1);
    this.rpc.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text: content },
    });
  }

  /** Full-document sync (simple and correct; Pyright handles it fine). */
  didChange(path: string, content: string): void {
    const uri = pathToUri(path);
    const version = (this.versions.get(uri) ?? 1) + 1;
    this.versions.set(uri, version);
    this.rpc.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ text: content }],
    });
  }

  didSave(path: string): void {
    this.rpc.notify("textDocument/didSave", { textDocument: { uri: pathToUri(path) } });
  }

  didClose(path: string): void {
    const uri = pathToUri(path);
    this.versions.delete(uri);
    this.rpc.notify("textDocument/didClose", { textDocument: { uri } });
  }

  isOpen(path: string): boolean {
    return this.versions.has(pathToUri(path));
  }

  private positionParams(path: string, line: number, column: number) {
    // Callers pass 1-based editor coordinates; LSP is 0-based.
    return {
      textDocument: { uri: pathToUri(path) },
      position: { line: line - 1, character: column - 1 },
    };
  }

  async completion(path: string, line: number, column: number): Promise<CompletionEntry[]> {
    const result = await this.rpc.request<LspCompletionList | LspCompletionItem[] | null>(
      "textDocument/completion",
      this.positionParams(path, line, column),
      15_000,
    );
    if (!result) return [];
    const items = Array.isArray(result) ? result : result.items;
    return items.map(completionToEntry);
  }

  async hover(path: string, line: number, column: number): Promise<HoverEntry | null> {
    const result = await this.rpc.request<LspHover | null>(
      "textDocument/hover",
      this.positionParams(path, line, column),
      15_000,
    );
    return hoverToEntry(result);
  }

  async definition(path: string, line: number, column: number): Promise<LocationEntry[]> {
    const result = await this.rpc.request<LspLocation | LspLocation[] | LspLocationLink[] | null>(
      "textDocument/definition",
      this.positionParams(path, line, column),
      15_000,
    );
    return locationsToEntries(result);
  }

  async references(path: string, line: number, column: number): Promise<LocationEntry[]> {
    const result = await this.rpc.request<LspLocation[] | null>(
      "textDocument/references",
      { ...this.positionParams(path, line, column), context: { includeDeclaration: true } },
      15_000,
    );
    return locationsToEntries(result);
  }

  async stop(): Promise<void> {
    this.ready = false;
    try {
      await this.rpc.request("shutdown", undefined, 3_000);
      this.rpc.notify("exit");
    } catch {
      /* server already gone — transport close will clean up */
    }
    this.rpc.dispose();
  }
}

/** The launch command the Rust bridge spawns (stdio transport). */
export const PYRIGHT_LAUNCH = {
  command: "pyright-langserver",
  args: ["--stdio"],
} as const;

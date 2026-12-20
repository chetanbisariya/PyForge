import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import cssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import {
  pathToUri,
  uriToPath,
  type CompletionEntry,
  type HoverEntry,
  type LocationEntry,
} from "../modules/lsp";

// Bundle Monaco locally (no CDN) so the desktop app works fully offline.
self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "json") return new jsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new cssWorker();
    if (label === "html") return new htmlWorker();
    if (label === "typescript" || label === "javascript") return new tsWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

const KEYWORDS = [
  "False", "None", "True", "and", "as", "assert", "async", "await", "break",
  "class", "continue", "def", "del", "elif", "else", "except", "finally",
  "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal",
  "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
];
const BUILTINS = [
  "print", "len", "range", "str", "int", "float", "bool", "list", "dict",
  "set", "tuple", "open", "enumerate", "zip", "map", "filter", "sorted",
  "sum", "min", "max", "abs", "isinstance", "type", "repr", "input",
];
const HOVER_DOCS: Record<string, string> = {
  print: "print(*objects, sep=' ', end='\\n') — print objects to stdout.",
  len: "len(obj) — return the number of items in a container.",
  range: "range(stop) / range(start, stop[, step]) — immutable sequence of numbers.",
  enumerate: "enumerate(iterable, start=0) — yield (index, value) pairs.",
  isinstance: "isinstance(obj, classinfo) — return True if obj is an instance of classinfo.",
  def: "Define a function.",
  class: "Define a class.",
  async: "Mark a function or block as asynchronous.",
  await: "Wait for an awaitable to complete (inside async def).",
  with: "Context manager block: guarantees __exit__ runs (e.g. closing files).",
  yield: "Turn a function into a generator, producing values lazily.",
};

/**
 * Bridge to the Pyright LSP client, injected by the store (EditorPane calls
 * setLspBridge on mount). Kept as an interface here so this module does not
 * import the store. When the bridge is absent/not ready (web build, Pyright
 * not installed), providers fall back to the built-in assistance below.
 */
export interface LspBridge {
  isReady: () => boolean;
  completion: (path: string, line: number, column: number) => Promise<CompletionEntry[]>;
  hover: (path: string, line: number, column: number) => Promise<HoverEntry | null>;
  definition: (path: string, line: number, column: number) => Promise<LocationEntry[]>;
  references: (path: string, line: number, column: number) => Promise<LocationEntry[]>;
}

let lspBridge: LspBridge | null = null;
export function setLspBridge(bridge: LspBridge): void {
  lspBridge = bridge;
}

/** LSP CompletionItemKind (1-25) → Monaco CompletionItemKind. */
const COMPLETION_KINDS: Record<number, monaco.languages.CompletionItemKind> = {
  1: monaco.languages.CompletionItemKind.Text,
  2: monaco.languages.CompletionItemKind.Method,
  3: monaco.languages.CompletionItemKind.Function,
  4: monaco.languages.CompletionItemKind.Constructor,
  5: monaco.languages.CompletionItemKind.Field,
  6: monaco.languages.CompletionItemKind.Variable,
  7: monaco.languages.CompletionItemKind.Class,
  8: monaco.languages.CompletionItemKind.Interface,
  9: monaco.languages.CompletionItemKind.Module,
  10: monaco.languages.CompletionItemKind.Property,
  11: monaco.languages.CompletionItemKind.Unit,
  12: monaco.languages.CompletionItemKind.Value,
  13: monaco.languages.CompletionItemKind.Enum,
  14: monaco.languages.CompletionItemKind.Keyword,
  15: monaco.languages.CompletionItemKind.Snippet,
  16: monaco.languages.CompletionItemKind.Color,
  17: monaco.languages.CompletionItemKind.File,
  18: monaco.languages.CompletionItemKind.Reference,
  19: monaco.languages.CompletionItemKind.Folder,
  20: monaco.languages.CompletionItemKind.EnumMember,
  21: monaco.languages.CompletionItemKind.Constant,
  22: monaco.languages.CompletionItemKind.Struct,
  23: monaco.languages.CompletionItemKind.Event,
  24: monaco.languages.CompletionItemKind.Operator,
  25: monaco.languages.CompletionItemKind.TypeParameter,
};

function modelPath(model: monaco.editor.ITextModel): string {
  return uriToPath(model.uri.toString());
}

function toMonacoLocation(entry: LocationEntry): monaco.languages.Location {
  return {
    uri: monaco.Uri.parse(pathToUri(entry.path)),
    range: new monaco.Range(
      entry.range.startLineNumber,
      entry.range.startColumn,
      entry.range.endLineNumber,
      entry.range.endColumn,
    ),
  };
}

let providersRegistered = false;

/**
 * Python language providers. With Pyright connected (desktop build) these
 * are backed by the real LSP session: completion, hover, cross-file
 * definition and references. Without it, they fall back to keyword/builtin
 * completion, builtin hover docs, and same-file go-to-definition.
 */
export function registerPythonProviders(): void {
  if (providersRegistered) return;
  providersRegistered = true;

  monaco.languages.registerCompletionItemProvider("python", {
    triggerCharacters: ["."],
    async provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      if (lspBridge?.isReady()) {
        try {
          const entries = await lspBridge.completion(
            modelPath(model),
            position.lineNumber,
            position.column,
          );
          if (entries.length > 0) {
            return {
              suggestions: entries.map((entry) => ({
                label: entry.label,
                kind: COMPLETION_KINDS[entry.kind] ?? monaco.languages.CompletionItemKind.Text,
                detail: entry.detail,
                documentation: entry.documentation
                  ? { value: entry.documentation }
                  : undefined,
                insertText: entry.insertText,
                insertTextRules: entry.isSnippet
                  ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : undefined,
                filterText: entry.filterText,
                sortText: entry.sortText,
                range: entry.range ?? range,
              })),
            };
          }
        } catch {
          /* fall through to built-in suggestions */
        }
      }
      const suggestions: monaco.languages.CompletionItem[] = [
        ...KEYWORDS.map((k) => ({
          label: k,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: k,
          range,
        })),
        ...BUILTINS.map((b) => ({
          label: b,
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: `${b}($0)`,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
        })),
        {
          label: "def main",
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: 'def main() -> None:\n    $0\n\n\nif __name__ == "__main__":\n    main()',
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
        },
        {
          label: "class",
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: "class ${1:Name}:\n    def __init__(self$2) -> None:\n        $0",
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
        },
      ];
      return { suggestions };
    },
  });

  monaco.languages.registerHoverProvider("python", {
    async provideHover(model, position) {
      if (lspBridge?.isReady()) {
        try {
          const hover = await lspBridge.hover(
            modelPath(model),
            position.lineNumber,
            position.column,
          );
          if (hover) {
            return {
              range: hover.range
                ? new monaco.Range(
                    hover.range.startLineNumber,
                    hover.range.startColumn,
                    hover.range.endLineNumber,
                    hover.range.endColumn,
                  )
                : undefined,
              contents: [{ value: hover.markdown }],
            };
          }
        } catch {
          /* fall through */
        }
      }
      const word = model.getWordAtPosition(position);
      if (!word || !HOVER_DOCS[word.word]) return null;
      return {
        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
        contents: [{ value: `**${word.word}**\n\n${HOVER_DOCS[word.word]}` }],
      };
    },
  });

  monaco.languages.registerDefinitionProvider("python", {
    async provideDefinition(model, position) {
      if (lspBridge?.isReady()) {
        try {
          const locations = await lspBridge.definition(
            modelPath(model),
            position.lineNumber,
            position.column,
          );
          if (locations.length > 0) return locations.map(toMonacoLocation);
        } catch {
          /* fall through */
        }
      }
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      const pattern = new RegExp(`^\\s*(async\\s+def|def|class)\\s+${word.word}\\b`);
      for (let line = 1; line <= model.getLineCount(); line += 1) {
        if (pattern.test(model.getLineContent(line))) {
          return {
            uri: model.uri,
            range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)),
          };
        }
      }
      return null;
    },
  });

  monaco.languages.registerReferenceProvider("python", {
    async provideReferences(model, position) {
      if (!lspBridge?.isReady()) return null;
      try {
        const locations = await lspBridge.references(
          modelPath(model),
          position.lineNumber,
          position.column,
        );
        return locations.map(toMonacoLocation);
      } catch {
        return null;
      }
    },
  });
}

export { monaco };

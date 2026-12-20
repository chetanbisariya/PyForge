import { useEffect, useRef } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { monaco, registerPythonProviders, setLspBridge } from "../lib/monaco";
import { lspBridge, useIdeStore } from "../store/useIdeStore";
import { pathToUri, uriToPath } from "../modules/lsp";

let openerRegistered = false;

export default function EditorPane() {
  const openFiles = useIdeStore((s) => s.openFiles);
  const activePath = useIdeStore((s) => s.activePath);
  const setActive = useIdeStore((s) => s.setActive);
  const closeFile = useIdeStore((s) => s.closeFile);
  const updateContent = useIdeStore((s) => s.updateContent);
  const settings = useIdeStore((s) => s.settings);
  const setCursor = useIdeStore((s) => s.setCursor);
  const breakpoints = useIdeStore((s) => s.breakpoints);
  const toggleBreakpoint = useIdeStore((s) => s.toggleBreakpoint);
  const lspDiagnostics = useIdeStore((s) => s.lspDiagnostics);
  const debugCurrentPath = useIdeStore((s) => s.debugCurrentPath);
  const debugCurrentLine = useIdeStore((s) => s.debugCurrentLine);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorationsRef = useRef<string[]>([]);

  const active = openFiles.find((f) => f.path === activePath) ?? null;

  // Reveal-line requests from Search / Problems / Debug panels.
  useEffect(() => {
    const handler = (e: Event) => {
      const { line } = (e as CustomEvent<{ line: number }>).detail;
      const editor = editorRef.current;
      if (editor) {
        editor.revealLineInCenter(line);
        editor.setPosition({ lineNumber: line, column: 1 });
        editor.focus();
      }
    };
    window.addEventListener("pyforge:reveal", handler);
    return () => window.removeEventListener("pyforge:reveal", handler);
  }, []);

  // Breakpoint glyphs + debug current-line highlight for the active file.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !activePath) return;
    const lines = breakpoints[activePath] ?? [];
    const decorations: monaco.editor.IModelDeltaDecoration[] = lines.map((line) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: { isWholeLine: false, glyphMarginClassName: "pyforge-breakpoint" },
    }));
    if (debugCurrentPath === activePath && debugCurrentLine) {
      decorations.push({
        range: new monaco.Range(debugCurrentLine, 1, debugCurrentLine, 1),
        options: {
          isWholeLine: true,
          className: "pyforge-debug-line",
          glyphMarginClassName: "pyforge-debug-arrow",
        },
      });
    }
    decorationsRef.current = editor.deltaDecorations(decorationsRef.current, decorations);
  }, [breakpoints, activePath, active?.content, debugCurrentPath, debugCurrentLine]);

  // Pyright diagnostics → Monaco markers on every open model.
  useEffect(() => {
    for (const model of monaco.editor.getModels()) {
      const path = uriToPath(model.uri.toString());
      const diagnostics = lspDiagnostics[path] ?? [];
      monaco.editor.setModelMarkers(
        model,
        "pyforge-pyright",
        diagnostics.map((d) => ({
          severity:
            d.severity === 1
              ? monaco.MarkerSeverity.Error
              : d.severity === 2
                ? monaco.MarkerSeverity.Warning
                : monaco.MarkerSeverity.Info,
          message: d.code !== undefined ? `${d.message} (${d.code})` : d.message,
          source: d.source ?? "pyright",
          startLineNumber: d.range.start.line + 1,
          startColumn: d.range.start.character + 1,
          endLineNumber: d.range.end.line + 1,
          endColumn: Math.max(d.range.end.character + 1, d.range.start.character + 2),
        })),
      );
    }
  }, [lspDiagnostics, activePath]);

  const onMount: OnMount = (editor) => {
    editorRef.current = editor;
    setLspBridge(lspBridge);
    registerPythonProviders();
    if (!openerRegistered) {
      openerRegistered = true;
      // Cross-file go-to-definition / references: open the target tab.
      monaco.editor.registerEditorOpener({
        openCodeEditor: async (_source, resource, selectionOrPosition) => {
          const path = uriToPath(resource.toString());
          const store = useIdeStore.getState();
          try {
            await store.openFile(path);
          } catch {
            return false;
          }
          const line =
            selectionOrPosition && "startLineNumber" in selectionOrPosition
              ? selectionOrPosition.startLineNumber
              : selectionOrPosition?.lineNumber;
          if (line) {
            setTimeout(() => {
              editorRef.current?.revealLineInCenter(line);
              editorRef.current?.setPosition({
                lineNumber: line,
                column:
                  selectionOrPosition && "startColumn" in selectionOrPosition
                    ? selectionOrPosition.startColumn
                    : 1,
              });
              editorRef.current?.focus();
            }, 60);
          }
          return true;
        },
      });
    }
    editor.onDidChangeCursorPosition((e) => setCursor(e.position.lineNumber, e.position.column));
    editor.onMouseDown((e) => {
      if (
        e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN &&
        e.target.position
      ) {
        const path = useIdeStore.getState().activePath;
        if (path) toggleBreakpoint(path, e.target.position.lineNumber);
      }
    });
  };

  if (!active) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 opacity-60">
        <div className="text-5xl">🔥</div>
        <p className="text-lg font-semibold">PyForge</p>
        <p className="text-sm">Open a file from the explorer, or press {settings.keybindings.palette}.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex overflow-x-auto border-b border-black/10 dark:border-white/10">
        {openFiles.map((f) => {
          const dirty = f.content !== f.savedContent;
          return (
            <div
              key={f.path}
              onClick={() => setActive(f.path)}
              className={`group flex shrink-0 cursor-pointer items-center gap-2 border-r border-black/10 px-3 py-1.5 text-sm dark:border-white/10 ${
                f.path === activePath ? "bg-amber-500/15 font-medium" : "opacity-70 hover:opacity-100"
              }`}
              title={f.path}
            >
              <span>{f.name}</span>
              {dirty ? (
                <span className="text-amber-500" title="Unsaved changes">●</span>
              ) : (
                <button
                  className="opacity-0 group-hover:opacity-70"
                  onClick={(e) => { e.stopPropagation(); closeFile(f.path); }}
                  title="Close"
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          path={pathToUri(active.path)}
          language={active.language}
          value={active.content}
          theme={settings.theme === "dark" ? "vs-dark" : "light"}
          onMount={onMount}
          onChange={(value) => updateContent(active.path, value ?? "")}
          options={{
            fontSize: settings.fontSize,
            tabSize: settings.tabSize,
            wordWrap: settings.wordWrap ? "on" : "off",
            minimap: { enabled: settings.minimap },
            glyphMargin: true,
            bracketPairColorization: { enabled: true },
            folding: true,
            automaticLayout: true,
            scrollBeyondLastLine: false,
            renderWhitespace: "selection",
          }}
        />
      </div>
    </div>
  );
}

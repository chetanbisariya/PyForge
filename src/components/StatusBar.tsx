import { useIdeStore } from "../store/useIdeStore";
import { basename } from "../lib/utils";

export default function StatusBar() {
  const branch = useIdeStore((s) => s.branch);
  const problems = useIdeStore((s) => s.problems);
  const cursor = useIdeStore((s) => s.cursor);
  const settings = useIdeStore((s) => s.settings);
  const setSettings = useIdeStore((s) => s.setSettings);
  const interpreters = useIdeStore((s) => s.interpreters);
  const fsKind = useIdeStore((s) => s.fsKind);
  const setBottom = useIdeStore((s) => s.setBottom);
  const activePath = useIdeStore((s) => s.activePath);
  const lspStatus = useIdeStore((s) => s.lspStatus);
  const lspDetail = useIdeStore((s) => s.lspDetail);
  const debugStatus = useIdeStore((s) => s.debugStatus);
  const setSidebar = useIdeStore((s) => s.setSidebar);

  const interp = interpreters.find((i) => i.path === settings.interpreter);
  const inVenv = settings.interpreter.includes(".venv") || settings.interpreter.includes("venv");
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.filter((p) => p.severity === "warning").length;

  return (
    <footer className="flex items-center gap-4 bg-amber-500 px-3 py-1 text-xs font-medium text-black">
      <span>{fsKind === "demo" ? "🌐 Web" : "🖥 Desktop"}</span>
      {branch && <span>⎇ {branch}</span>}
      <button onClick={() => setSidebar("python")} title={lspDetail || "Pyright LSP status"}>
        {lspStatus === "ready"
          ? "💡 Pyright"
          : lspStatus === "starting"
            ? "💡 Pyright…"
            : "💡 Pyright off"}
      </button>
      {debugStatus !== "idle" && (
        <button onClick={() => setSidebar("debug")} title="Debug session">
          🐞 {debugStatus}
        </button>
      )}
      <button onClick={() => setBottom("problems")} title="Show problems">
        ⛔ {errors} ⚠️ {warnings}
      </button>
      <span className="flex-1 truncate">{activePath ? basename(activePath) : ""}</span>
      <span>
        {interp ? `🐍 ${interp.version.replace("Python ", "")}` : "🐍 —"}
        {inVenv ? " (.venv)" : ""}
      </span>
      <span>Ln {cursor.line}, Col {cursor.column}</span>
      <span>Spaces: {settings.tabSize}</span>
      <button onClick={() => setSettings({ theme: settings.theme === "dark" ? "light" : "dark" })}>
        {settings.theme === "dark" ? "☀ Light" : "🌙 Dark"}
      </button>
    </footer>
  );
}

import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "@xterm/xterm/css/xterm.css";
import { isTauri } from "../lib/filesystem";
import { useIdeStore } from "../store/useIdeStore";

/**
 * Integrated terminal.
 * Desktop: a real PTY (portable-pty in Rust) running the user's shell.
 * Web build: a clearly-labelled local mini-shell (help/echo/clear/pwd) —
 * it cannot run system commands, and says so.
 */
export default function TerminalPanel() {
  const hostRef = useRef<HTMLDivElement>(null);
  const workspaceRoot = useIdeStore((s) => s.workspaceRoot);
  const theme = useIdeStore((s) => s.settings.theme);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
      fontSize: 13,
      cursorBlink: true,
      theme: theme === "dark"
        ? { background: "#0d1117", foreground: "#e6edf3" }
        : { background: "#ffffff", foreground: "#1f2328" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();

    let disposed = false;
    let unlisten: (() => void) | undefined;

    if (isTauri()) {
      void (async () => {
        unlisten = await listen<string>("terminal-output", (e) => term.write(e.payload));
        if (disposed) return;
        await invoke("start_terminal", {
          cwd: workspaceRoot || null,
          cols: term.cols,
          rows: term.rows,
        }).catch((err) => term.writeln(`\r\nFailed to start shell: ${String(err)}`));
      })();
      const dataSub = term.onData((data) => {
        void invoke("write_terminal", { data }).catch(() => undefined);
      });
      const resizeSub = term.onResize(({ cols, rows }) => {
        void invoke("resize_terminal", { cols, rows }).catch(() => undefined);
      });
      const observer = new ResizeObserver(() => fit.fit());
      observer.observe(host);
      return () => {
        disposed = true;
        observer.disconnect();
        dataSub.dispose();
        resizeSub.dispose();
        unlisten?.();
        void invoke("kill_terminal").catch(() => undefined);
        term.dispose();
      };
    }

    // Web-build mini-shell.
    term.writeln("PyForge web terminal — the browser cannot run system commands (use Run for Pyodide).");
    term.writeln("Try: help, echo <text>, pwd, clear. Use the desktop build for a real shell.");
    let line = "";
    const prompt = () => term.write("\r\npyforge-web $ ");
    prompt();
    const dataSub = term.onData((data) => {
      for (const ch of data) {
        if (ch === "\r") {
          const cmd = line.trim();
          line = "";
          term.write("\r\n");
          if (cmd === "clear") term.clear();
          else if (cmd === "help") term.writeln("Commands: help, echo <text>, pwd, clear");
          else if (cmd === "pwd") term.writeln(workspaceRoot);
          else if (cmd.startsWith("echo ")) term.writeln(cmd.slice(5));
          else if (cmd) term.writeln(`demo shell: '${cmd.split(" ")[0]}' needs the desktop build`);
          prompt();
        } else if (ch === "\u007f") {
          if (line.length > 0) {
            line = line.slice(0, -1);
            term.write("\b \b");
          }
        } else if (ch >= " ") {
          line += ch;
          term.write(ch);
        }
      }
    });
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(host);
    return () => {
      disposed = true;
      observer.disconnect();
      dataSub.dispose();
      term.dispose();
    };
    // Re-create only when workspace/theme changes.
  }, [workspaceRoot, theme]);

  return <div ref={hostRef} className="h-full w-full overflow-hidden" />;
}

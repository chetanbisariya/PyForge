/**
 * In-browser Python execution for the web build, via Pyodide loaded on
 * demand from CDN (not vendored — the first Run downloads ~10 MB of WASM,
 * then the browser caches it). Desktop builds never touch this module;
 * they run the real interpreter through Rust.
 *
 * The pure helpers (line splitting, runner state, path mapping) are
 * unit-tested; the Pyodide runtime itself is exercised by the Node smoke
 * test in scripts/smoke-pyodide.mjs when the package is available.
 */

export type PyodideStatus = "idle" | "loading" | "ready" | "running" | "error";

export const PYODIDE_VERSION = "0.26.4";
export const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

/** Split a stream of text chunks into complete lines, buffering partials. */
export function createLineSplitter(onLine: (line: string) => void): {
  push: (chunk: string) => void;
  flush: () => void;
} {
  let buffer = "";
  return {
    push(chunk: string) {
      buffer += chunk;
      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        onLine(buffer.slice(0, idx).replace(/\r$/, ""));
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf("\n");
      }
    },
    flush() {
      if (buffer.length > 0) {
        onLine(buffer.replace(/\r$/, ""));
        buffer = "";
      }
    },
  };
}

/** Map a workspace file path to its path inside the Pyodide filesystem. */
export function toPyodidePath(workspaceRoot: string, path: string): string {
  const root = workspaceRoot.replace(/\/$/, "");
  const relative = path.startsWith(root + "/") ? path.slice(root.length + 1) : path.split("/").pop() ?? path;
  return `/workspace/${relative}`;
}

interface PyodideFs {
  mkdirTree: (path: string) => void;
  writeFile: (path: string, data: string, options?: { encoding: string }) => void;
}

export interface PyodideRuntime {
  FS: PyodideFs;
  setStdout: (options: { batched: (text: string) => void }) => void;
  setStderr: (options: { batched: (text: string) => void }) => void;
  runPythonAsync: (code: string) => Promise<unknown>;
}

type Loader = () => Promise<PyodideRuntime>;

/**
 * Owns the load-once lifecycle. The loader is injectable so the state
 * machine is testable without a browser or the WASM runtime.
 */
export class PyodideRunner {
  status: PyodideStatus = "idle";
  private runtime: PyodideRuntime | null = null;
  private loading: Promise<PyodideRuntime> | null = null;

  constructor(private loader: Loader = loadPyodideFromCdn) {}

  async ensureLoaded(
    onStatus?: (status: PyodideStatus) => void,
  ): Promise<PyodideRuntime> {
    if (this.runtime) return this.runtime;
    if (!this.loading) {
      this.status = "loading";
      onStatus?.(this.status);
      this.loading = this.loader()
        .then((runtime) => {
          this.runtime = runtime;
          this.status = "ready";
          onStatus?.(this.status);
          return runtime;
        })
        .catch((err: unknown) => {
          this.status = "error";
          this.loading = null;
          onStatus?.(this.status);
          throw err;
        });
    }
    return this.loading;
  }

  async run(options: {
    files: Record<string, string>;
    workspaceRoot: string;
    entryPath: string;
    onLine: (stream: "stdout" | "stderr" | "info", text: string) => void;
  }): Promise<void> {
    const { files, workspaceRoot, entryPath, onLine } = options;
    if (this.status !== "ready" && this.status !== "running") {
      onLine("info", "Loading Python runtime (Pyodide from CDN, first run only)…");
    }
    const runtime = await this.ensureLoaded();
    this.status = "running";
    const stdout = createLineSplitter((line) => onLine("stdout", line));
    const stderr = createLineSplitter((line) => onLine("stderr", line));
    try {
      // Sync the workspace into the in-memory FS so imports between files work.
      for (const [path, content] of Object.entries(files)) {
        const target = toPyodidePath(workspaceRoot, path);
        const dir = target.slice(0, target.lastIndexOf("/"));
        runtime.FS.mkdirTree(dir);
        runtime.FS.writeFile(target, content, { encoding: "utf8" });
      }
      runtime.setStdout({ batched: (text) => stdout.push(text + "\n") });
      runtime.setStderr({ batched: (text) => stderr.push(text + "\n") });
      const entry = toPyodidePath(workspaceRoot, entryPath);
      await runtime.runPythonAsync(
        [
          "import runpy, sys, os",
          "os.chdir('/workspace')",
          "if '/workspace' not in sys.path: sys.path.insert(0, '/workspace')",
          `runpy.run_path(${JSON.stringify(entry)}, run_name='__main__')`,
        ].join("\n"),
      );
    } catch (err) {
      // Pyodide surfaces Python tracebacks as the error message.
      const message = err instanceof Error ? err.message : String(err);
      message.split("\n").forEach((line) => onLine("stderr", line));
      throw new Error("Python program exited with an error (see output above).");
    } finally {
      stdout.flush();
      stderr.flush();
      this.status = "ready";
    }
  }
}

declare global {
  interface Window {
    loadPyodide?: (options: { indexURL: string }) => Promise<PyodideRuntime>;
  }
}

async function loadPyodideFromCdn(): Promise<PyodideRuntime> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error("Pyodide is only available in the browser web build.");
  }
  if (!window.loadPyodide) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${PYODIDE_CDN}pyodide.js`;
      script.onload = () => resolve();
      script.onerror = () =>
        reject(new Error(`Could not load Pyodide from ${PYODIDE_CDN} (offline?)`));
      document.head.appendChild(script);
    });
  }
  if (!window.loadPyodide) throw new Error("Pyodide failed to initialise.");
  return window.loadPyodide({ indexURL: PYODIDE_CDN });
}

const runner = new PyodideRunner();

export function pyodideStatus(): PyodideStatus {
  return runner.status;
}

export async function runPythonInBrowser(options: {
  files: Record<string, string>;
  workspaceRoot: string;
  entryPath: string;
  onLine: (stream: "stdout" | "stderr" | "info", text: string) => void;
}): Promise<void> {
  return runner.run(options);
}

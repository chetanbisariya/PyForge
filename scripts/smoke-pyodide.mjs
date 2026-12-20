/**
 * Headless Pyodide smoke test: runs the shipped PyodideRunner
 * (src/lib/pyodide.ts) against the `pyodide` npm package in Node — the
 * same runtime the web build loads from CDN in the browser.
 *
 * Usage (from the repo root):
 *   mkdir -p /tmp/pyodide-test && cd /tmp/pyodide-test
 *   npm init -y && npm install pyodide@0.26.4
 *   cd /path/to/pyforge
 *   npx esbuild src/lib/pyodide.ts --bundle --format=esm \
 *     --outfile=/tmp/pyodide-test/pyodide-runner.mjs
 *   cp scripts/smoke-pyodide.mjs /tmp/pyodide-test/
 *   node /tmp/pyodide-test/smoke-pyodide.mjs
 */
import { loadPyodide } from "pyodide";
import { PyodideRunner } from "./pyodide-runner.mjs";

const runner = new PyodideRunner(async () => loadPyodide());
const lines = [];
await runner.run({
  files: {
    "/demo/hello/main.py": [
      "from greeter import greet",
      'print(greet("Pyodide"))',
      "print(sum(range(5)))",
      "",
    ].join("\n"),
    "/demo/hello/greeter.py": 'def greet(name):\n    return f"Hello, {name}!"\n',
  },
  workspaceRoot: "/demo/hello",
  entryPath: "/demo/hello/main.py",
  onLine: (stream, text) => lines.push(`${stream}: ${text}`),
});
console.log(lines.join("\n"));
const ok =
  lines.includes("stdout: Hello, Pyodide!") && lines.includes("stdout: 10");
console.log(ok ? "PASS  Pyodide executed workspace code with cross-file import" : "FAIL");
process.exit(ok ? 0 : 1);

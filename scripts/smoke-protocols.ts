/**
 * Real-protocol smoke tests: drive the actual pyright-langserver and
 * debugpy adapter over stdio using the exact client code the app ships
 * (src/modules/lsp.ts, src/modules/debugger.ts, src/lib/protocol.ts).
 *
 * Usage:
 *   PYFORGE_PYTHON=/path/to/venv/bin/python \
 *   PYRIGHT_LANGSERVER=/path/to/pyright-langserver \
 *   npm run smoke:protocols
 *
 * Defaults look in /tmp/pyforge-test-venv, then PATH / python3.
 * Exits non-zero if any check fails.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeFrame, FrameDecoder, type MessageTransport } from "../src/lib/protocol";
import { LspClient } from "../src/modules/lsp";
import { buildLaunchConfig, DapClient, type StoppedEvent } from "../src/modules/debugger";
import type { Problem } from "../src/types";

const VENV = "/tmp/pyforge-test-venv";
const PYTHON =
  process.env.PYFORGE_PYTHON ??
  (existsSync(join(VENV, "bin/python")) ? join(VENV, "bin/python") : "python3");
const PYRIGHT =
  process.env.PYRIGHT_LANGSERVER ??
  (existsSync(join(VENV, "bin/pyright-langserver"))
    ? join(VENV, "bin/pyright-langserver")
    : "pyright-langserver");
const WORKSPACE = process.env.PYFORGE_SMOKE_WS ?? "/tmp/pyforge-smoke-ws";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

class NodeStdioTransport implements MessageTransport {
  private decoder = new FrameDecoder();
  private messageHandlers = new Set<(m: unknown) => void>();
  private closeHandlers = new Set<() => void>();
  private child: ChildProcess;

  constructor(command: string, args: string[], cwd: string) {
    this.child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout?.on("data", (chunk: Buffer) => {
      for (const message of this.decoder.push(new Uint8Array(chunk))) {
        this.messageHandlers.forEach((h) => h(message));
      }
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`[${command} stderr] ${chunk.toString()}`);
    });
    this.child.on("exit", () => this.closeHandlers.forEach((h) => h()));
    this.child.on("error", (err) => {
      console.error(`Failed to spawn ${command}: ${err.message}`);
      this.closeHandlers.forEach((h) => h());
    });
  }

  send(message: unknown): void {
    this.child.stdin?.write(encodeFrame(message));
  }
  onMessage(handler: (m: unknown) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }
  onClose(handler: () => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }
  close(): void {
    this.child.kill();
  }
}

function waitFor<T>(
  register: (resolve: (value: T) => void) => void,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${label}`)),
      timeoutMs,
    );
    register((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

function writeWorkspace(): { main: string; greeter: string; comp: string; debuggee: string } {
  mkdirSync(WORKSPACE, { recursive: true });
  const greeter = join(WORKSPACE, "greeter.py");
  const main = join(WORKSPACE, "main.py");
  const comp = join(WORKSPACE, "comp.py");
  const debuggee = join(WORKSPACE, "debuggee.py");
  writeFileSync(
    greeter,
    ['"""Greeter module."""', "", "", "def greet(name: str) -> str:", '    return f"Hello, {name}!"', ""].join("\n"),
  );
  writeFileSync(
    main,
    [
      "from greeter import greet",
      "",
      'message: str = greet("world")',
      'wrong: int = greet("world")',
      "print(message)",
      "",
    ].join("\n"),
  );
  writeFileSync(comp, ["import greeter", "", "greeter.", ""].join("\n"));
  writeFileSync(
    debuggee,
    [
      "def add(a: int, b: int) -> int:",
      "    total = a + b",
      "    return total",
      "",
      "result = add(2, 3)",
      "print(result)",
      "",
    ].join("\n"),
  );
  return { main, greeter, comp, debuggee };
}

async function smokeLsp(files: ReturnType<typeof writeWorkspace>): Promise<void> {
  console.log(`\n== Pyright LSP (${PYRIGHT}) ==`);
  const transport = new NodeStdioTransport(PYRIGHT, ["--stdio"], WORKSPACE);
  const client = new LspClient(transport);
  const diagnosticsByPath = new Map<string, Problem[]>();
  let notifyDiagnostics: (() => void) | null = null;
  client.onDiagnostics((_uri, problems) => {
    if (problems.length > 0) diagnosticsByPath.set(problems[0].path, problems);
    notifyDiagnostics?.();
  });
  try {
    await client.start({ workspaceRoot: WORKSPACE, interpreterPath: PYTHON });
    check("LSP initialize handshake", client.ready);

    const mainText = [
      "from greeter import greet",
      "",
      'message: str = greet("world")',
      'wrong: int = greet("world")',
      "print(message)",
      "",
    ].join("\n");
    client.didOpen(files.main, mainText);
    await waitFor<void>(
      (resolve) => {
        notifyDiagnostics = () => {
          if (diagnosticsByPath.has(files.main)) resolve();
        };
        if (diagnosticsByPath.has(files.main)) resolve();
      },
      60_000,
      "publishDiagnostics",
    );
    const problems = diagnosticsByPath.get(files.main) ?? [];
    const typeError = problems.find((p) => p.line === 4 && p.severity === "error");
    check(
      "publishDiagnostics reports the deliberate type error on line 4",
      Boolean(typeError),
      problems.map((p) => `${p.line}:${p.message}`).join(" | "),
    );

    const hover = await client.hover(files.main, 3, 17);
    check(
      "hover on greet() shows its signature",
      Boolean(hover && hover.markdown.includes("greet")),
      hover?.markdown.split("\n")[0] ?? "no hover",
    );

    const definition = await client.definition(files.main, 3, 17);
    check(
      "definition jumps cross-file to greeter.py:4",
      definition.some((d) => d.path === files.greeter && d.range.startLineNumber === 4),
      JSON.stringify(definition),
    );

    client.didOpen(files.greeter, '"""Greeter module."""\n\n\ndef greet(name: str) -> str:\n    return f"Hello, {name}!"\n');
    const references = await client.references(files.greeter, 4, 6);
    check(
      "references finds uses in main.py",
      references.some((r) => r.path === files.main),
      `${references.length} reference(s)`,
    );

    client.didOpen(files.comp, "import greeter\n\ngreeter.\n");
    const completions = await client.completion(files.comp, 3, 9);
    check(
      "completion after `greeter.` includes greet",
      completions.some((c) => c.label === "greet"),
      `${completions.length} item(s): ${completions.slice(0, 5).map((c) => c.label).join(", ")}`,
    );
  } finally {
    await client.stop().catch(() => undefined);
    transport.close();
  }
}

async function smokeDap(files: ReturnType<typeof writeWorkspace>): Promise<void> {
  console.log(`\n== debugpy DAP (${PYTHON} -m debugpy.adapter) ==`);
  const transport = new NodeStdioTransport(PYTHON, ["-m", "debugpy.adapter"], WORKSPACE);
  const client = new DapClient(transport);
  const output: string[] = [];
  client.on<{ category?: string; output: string }>("output", (body) => {
    if (body.category !== "telemetry") output.push(body.output);
  });
  try {
    await client.initialize();
    check("DAP initialize handshake", true);

    const firstStop = waitFor<StoppedEvent>(
      (resolve) => client.on<StoppedEvent>("stopped", resolve),
      30_000,
      "first stopped event",
    );
    await client.launchAndConfigure(
      buildLaunchConfig(files.debuggee, WORKSPACE, PYTHON),
      { [files.debuggee]: [2] },
    );
    check("launch + setBreakpoints + configurationDone", true);

    const stopped = await firstStop;
    check(
      "stopped at breakpoint",
      stopped.reason === "breakpoint" || stopped.reason === "step",
      `reason=${stopped.reason} thread=${stopped.threadId}`,
    );
    const threadId = stopped.threadId ?? (await client.threads())[0].id;

    const frames = await client.stackTrace(threadId);
    check(
      "stackTrace top frame is add() at line 2",
      frames[0]?.name === "add" && frames[0]?.line === 2,
      frames.map((f) => `${f.name}:${f.line}`).join(" <- "),
    );

    const scopes = await client.scopes(frames[0].id);
    const locals = scopes.find((s) => s.name.toLowerCase().includes("local")) ?? scopes[0];
    const variables = await client.variables(locals.variablesReference);
    const byName = new Map(variables.map((v) => [v.name, v.value]));
    check(
      "variables show a=2, b=3",
      byName.get("a") === "2" && byName.get("b") === "3",
      [...byName.entries()].map(([k, v]) => `${k}=${v}`).join(", "),
    );

    const secondStop = waitFor<StoppedEvent>(
      (resolve) => client.on<StoppedEvent>("stopped", resolve),
      30_000,
      "stopped after next",
    );
    await client.next(threadId);
    await secondStop;
    const frames2 = await client.stackTrace(threadId);
    check("step over (next) lands on line 3", frames2[0]?.line === 3, `line=${frames2[0]?.line}`);
    const scopes2 = await client.scopes(frames2[0].id);
    const locals2 = scopes2.find((s) => s.name.toLowerCase().includes("local")) ?? scopes2[0];
    const variables2 = await client.variables(locals2.variablesReference);
    check(
      "variables now include total=5",
      variables2.some((v) => v.name === "total" && v.value === "5"),
      variables2.map((v) => `${v.name}=${v.value}`).join(", "),
    );

    const terminated = waitFor<string>(
      (resolve) => {
        client.on("terminated", () => resolve("terminated"));
        client.on<{ exitCode: number }>("exited", (body) =>
          resolve(`exited:${body.exitCode}`),
        );
      },
      30_000,
      "terminated/exited",
    );
    await client.continue_(threadId);
    const how = await terminated;
    check("continue runs to completion", true, how);
    check(
      "program output captured via output events",
      output.join("").includes("5"),
      JSON.stringify(output.join("")),
    );
  } finally {
    await client.disconnect().catch(() => undefined);
    transport.close();
  }
}

async function main(): Promise<void> {
  const files = writeWorkspace();
  await smokeLsp(files);
  await smokeDap(files);
  console.log(failures === 0 ? "\nAll smoke checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error("Smoke test error:", err instanceof Error ? err.message : err);
  process.exit(1);
});

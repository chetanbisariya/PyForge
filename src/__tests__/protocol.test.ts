import { describe, expect, it } from "vitest";
import {
  encodeFrame,
  FrameDecoder,
  JsonRpcClient,
  type MessageTransport,
} from "../lib/protocol";
import {
  completionToEntry,
  diagnosticToProblem,
  hoverToEntry,
  locationsToEntries,
  LspClient,
  pathToUri,
  uriToPath,
} from "../modules/lsp";
import { buildLaunchConfig, DapClient } from "../modules/debugger";
import { createLineSplitter, PyodideRunner, toPyodidePath } from "../lib/pyodide";
import { crc32, createZip } from "../lib/zip";

/** In-memory transport pair for client tests. */
function fakeTransport() {
  const sent: unknown[] = [];
  let messageHandler: ((m: unknown) => void) | null = null;
  let closeHandler: (() => void) | null = null;
  const transport: MessageTransport = {
    send: (m) => {
      sent.push(m);
    },
    onMessage: (h) => {
      messageHandler = h;
      return () => undefined;
    },
    onClose: (h) => {
      closeHandler = h;
      return () => undefined;
    },
    close: () => undefined,
  };
  return {
    transport,
    sent,
    receive: (m: unknown) => messageHandler?.(m),
    close: () => closeHandler?.(),
  };
}

describe("Content-Length framing", () => {
  it("round-trips a message", () => {
    const decoder = new FrameDecoder();
    const messages = decoder.push(encodeFrame({ hello: "world" }));
    expect(messages).toEqual([{ hello: "world" }]);
    expect(decoder.pendingBytes).toBe(0);
  });

  it("handles byte-by-byte delivery including split UTF-8", () => {
    const decoder = new FrameDecoder();
    const frame = encodeFrame({ text: "héllo 🔥 wörld" });
    const out: unknown[] = [];
    for (const byte of frame) out.push(...decoder.push(new Uint8Array([byte])));
    expect(out).toEqual([{ text: "héllo 🔥 wörld" }]);
  });

  it("handles several messages in one chunk and a partial tail", () => {
    const decoder = new FrameDecoder();
    const a = encodeFrame({ n: 1 });
    const b = encodeFrame({ n: 2 });
    const joined = new Uint8Array(a.length + b.length);
    joined.set(a);
    joined.set(b, a.length);
    expect(decoder.push(joined.subarray(0, joined.length - 3))).toEqual([{ n: 1 }]);
    expect(decoder.push(joined.subarray(joined.length - 3))).toEqual([{ n: 2 }]);
  });

  it("tolerates extra headers (Content-Type)", () => {
    const body = new TextEncoder().encode('{"ok":true}');
    const header = new TextEncoder().encode(
      `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${body.length}\r\n\r\n`,
    );
    const frame = new Uint8Array(header.length + body.length);
    frame.set(header);
    frame.set(body, header.length);
    expect(new FrameDecoder().push(frame)).toEqual([{ ok: true }]);
  });
});

describe("JsonRpcClient", () => {
  it("resolves requests and dispatches notifications", async () => {
    const fake = fakeTransport();
    const client = new JsonRpcClient(fake.transport);
    const seen: unknown[] = [];
    client.onNotification("textDocument/publishDiagnostics", (p) => seen.push(p));
    const promise = client.request<{ ok: boolean }>("initialize", { a: 1 });
    expect(fake.sent[0]).toMatchObject({ jsonrpc: "2.0", id: 1, method: "initialize" });
    fake.receive({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: "x" } });
    fake.receive({ jsonrpc: "2.0", id: 1, result: { ok: true } });
    await expect(promise).resolves.toEqual({ ok: true });
    expect(seen).toEqual([{ uri: "x" }]);
  });

  it("rejects on error responses and on close", async () => {
    const fake = fakeTransport();
    const client = new JsonRpcClient(fake.transport);
    const p1 = client.request("bad");
    fake.receive({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "nope" } });
    await expect(p1).rejects.toThrow("nope");
    const p2 = client.request("later");
    fake.close();
    await expect(p2).rejects.toThrow("closed");
  });

  it("answers server requests", async () => {
    const fake = fakeTransport();
    const client = new JsonRpcClient(fake.transport);
    client.onServerRequest("workspace/configuration", () => [{ python: {} }]);
    fake.receive({ jsonrpc: "2.0", id: 99, method: "workspace/configuration", params: { items: [{}] } });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.sent.at(-1)).toMatchObject({ id: 99, result: [{ python: {} }] });
    fake.receive({ jsonrpc: "2.0", id: 100, method: "unknown/method", params: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.sent.at(-1)).toMatchObject({ id: 100, error: { code: -32601 } });
  });
});

describe("LSP mapping helpers", () => {
  it("converts paths and URIs (posix, windows, spaces)", () => {
    expect(pathToUri("/home/u/my proj/main.py")).toBe("file:///home/u/my%20proj/main.py");
    expect(uriToPath("file:///home/u/my%20proj/main.py")).toBe("/home/u/my proj/main.py");
    expect(pathToUri("C:\\proj\\main.py")).toBe("file:///C:/proj/main.py");
    expect(uriToPath("file:///C:/proj/main.py")).toBe("C:/proj/main.py");
  });

  it("maps diagnostics to problems with 1-based positions", () => {
    const problem = diagnosticToProblem("file:///w/main.py", {
      range: { start: { line: 2, character: 4 }, end: { line: 2, character: 9 } },
      severity: 1,
      code: "reportAssignmentType",
      source: "Pyright",
      message: "Type mismatch",
    });
    expect(problem).toEqual({
      path: "/w/main.py",
      line: 3,
      column: 5,
      message: "Type mismatch (reportAssignmentType)",
      severity: "error",
      source: "Pyright",
    });
  });

  it("maps completion items, hover, and locations/links", () => {
    expect(
      completionToEntry({
        label: "greet",
        kind: 3,
        detail: "(name: str) -> str",
        insertTextFormat: 2,
        textEdit: {
          range: { start: { line: 0, character: 1 }, end: { line: 0, character: 3 } },
          newText: "greet($0)",
        },
      }),
    ).toMatchObject({ label: "greet", insertText: "greet($0)", isSnippet: true });
    expect(hoverToEntry({ contents: { kind: "markdown", value: "**greet**" } })).toEqual({
      markdown: "**greet**",
      range: undefined,
    });
    expect(hoverToEntry(null)).toBeNull();
    expect(
      locationsToEntries([
        {
          targetUri: "file:///w/greeter.py",
          targetRange: { start: { line: 3, character: 0 }, end: { line: 4, character: 20 } },
          targetSelectionRange: {
            start: { line: 3, character: 4 },
            end: { line: 3, character: 9 },
          },
        },
      ]),
    ).toEqual([
      {
        path: "/w/greeter.py",
        range: { startLineNumber: 4, startColumn: 5, endLineNumber: 4, endColumn: 10 },
      },
    ]);
  });

  it("LspClient sends initialize/didOpen and surfaces diagnostics", async () => {
    const fake = fakeTransport();
    const client = new LspClient(fake.transport);
    const diagnostics: unknown[] = [];
    client.onDiagnostics((_uri, problems) => diagnostics.push(problems));
    const started = client.start({ workspaceRoot: "/w", interpreterPath: "/w/.venv/bin/python" });
    expect(fake.sent[0]).toMatchObject({ method: "initialize" });
    fake.receive({ jsonrpc: "2.0", id: 1, result: { capabilities: {} } });
    await started;
    expect(client.ready).toBe(true);
    client.didOpen("/w/main.py", "x = 1\n");
    expect(fake.sent.at(-1)).toMatchObject({
      method: "textDocument/didOpen",
      params: { textDocument: { uri: "file:///w/main.py", version: 1 } },
    });
    fake.receive({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri: "file:///w/main.py",
        diagnostics: [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            severity: 2,
            message: "unused",
          },
        ],
      },
    });
    expect(diagnostics).toHaveLength(1);
  });
});

describe("DapClient", () => {
  it("builds a launch config with internalConsole", () => {
    const config = buildLaunchConfig("/w/main.py", "/w", "/w/.venv/bin/python");
    expect(config).toMatchObject({
      type: "python",
      request: "launch",
      program: "/w/main.py",
      console: "internalConsole",
      justMyCode: true,
    });
  });

  it("launchAndConfigure waits for initialized, sets breakpoints, then configurationDone", async () => {
    const fake = fakeTransport();
    const client = new DapClient(fake.transport);
    const commands: string[] = [];
    const originalSend = fake.transport.send;
    fake.transport.send = (m) => {
      commands.push((m as { command: string }).command);
      return originalSend(m);
    };
    const launch = client.launchAndConfigure(
      buildLaunchConfig("/w/main.py", "/w", "python3"),
      { "/w/main.py": [3, 5] },
    );
    // Adapter: initialized event first, launch response after configuration.
    fake.receive({ seq: 1, type: "event", event: "initialized", body: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(commands).toEqual(["launch", "setBreakpoints"]);
    fake.receive({ seq: 2, type: "response", request_seq: 2, command: "setBreakpoints", success: true, body: {} });
    await new Promise((r) => setTimeout(r, 0));
    expect(commands).toEqual(["launch", "setBreakpoints", "configurationDone"]);
    fake.receive({ seq: 3, type: "response", request_seq: 3, command: "configurationDone", success: true, body: {} });
    fake.receive({ seq: 4, type: "response", request_seq: 1, command: "launch", success: true, body: {} });
    await launch;
  });

  it("rejects failed requests and dispatches events", async () => {
    const fake = fakeTransport();
    const client = new DapClient(fake.transport);
    const stopped: unknown[] = [];
    client.on("stopped", (body) => stopped.push(body));
    const promise = client.stackTrace(1);
    fake.receive({
      seq: 1, type: "response", request_seq: 1, command: "stackTrace",
      success: false, message: "not stopped",
    });
    await expect(promise).rejects.toThrow("not stopped");
    fake.receive({ seq: 2, type: "event", event: "stopped", body: { reason: "breakpoint", threadId: 1 } });
    expect(stopped).toEqual([{ reason: "breakpoint", threadId: 1 }]);
  });
});

describe("Pyodide helpers", () => {
  it("splits streamed output into lines", () => {
    const lines: string[] = [];
    const splitter = createLineSplitter((l) => lines.push(l));
    splitter.push("hel");
    splitter.push("lo\nwor");
    splitter.push("ld\npartial");
    splitter.flush();
    expect(lines).toEqual(["hello", "world", "partial"]);
  });

  it("maps workspace paths into the Pyodide FS", () => {
    expect(toPyodidePath("/demo/hello", "/demo/hello/pkg/mod.py")).toBe("/workspace/pkg/mod.py");
    expect(toPyodidePath("/demo/hello/", "/demo/hello/main.py")).toBe("/workspace/main.py");
  });

  it("runner loads once and reports state transitions", async () => {
    let loads = 0;
    const runner = new PyodideRunner(async () => {
      loads += 1;
      return {
        FS: { mkdirTree: () => undefined, writeFile: () => undefined },
        setStdout: () => undefined,
        setStderr: () => undefined,
        runPythonAsync: async () => undefined,
      };
    });
    const statuses: string[] = [];
    await runner.ensureLoaded((s) => statuses.push(s));
    await runner.ensureLoaded();
    expect(loads).toBe(1);
    expect(statuses).toEqual(["loading", "ready"]);
    expect(runner.status).toBe("ready");
  });

  it("runner surfaces load failures and can retry", async () => {
    let attempts = 0;
    const runner = new PyodideRunner(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      return {
        FS: { mkdirTree: () => undefined, writeFile: () => undefined },
        setStdout: () => undefined,
        setStderr: () => undefined,
        runPythonAsync: async () => undefined,
      };
    });
    await expect(runner.ensureLoaded()).rejects.toThrow("offline");
    expect(runner.status).toBe("error");
    await runner.ensureLoaded();
    expect(runner.status).toBe("ready");
  });
});

describe("zip writer", () => {
  it("computes CRC32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("produces a structurally valid archive", () => {
    const zip = createZip([
      { name: "main.py", data: new TextEncoder().encode("print('hi')\n") },
      { name: "pkg/mod.py", data: new TextEncoder().encode("x = 1\n") },
    ]);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50); // local header
    // End of central directory is the last 22 bytes.
    const eocd = zip.length - 22;
    expect(view.getUint32(eocd, true)).toBe(0x06054b50);
    expect(view.getUint16(eocd + 10, true)).toBe(2); // entry count
    const text = new TextDecoder().decode(zip);
    expect(text).toContain("main.py");
    expect(text).toContain("pkg/mod.py");
    expect(text).toContain("print('hi')");
  });
});

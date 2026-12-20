import type { MessageTransport } from "../lib/protocol";

/**
 * Debug Adapter Protocol client for debugpy.
 *
 * Pure TypeScript over a MessageTransport (Tauri bridge on desktop, Node
 * stdio in the smoke tests). The Rust side spawns
 * `<interpreter> -m debugpy.adapter` (stdio mode) and bridges framed DAP
 * messages; this client owns the session logic: initialize → launch →
 * (initialized event) → setBreakpoints → configurationDone, then stepping,
 * stack traces, scopes and variables.
 */

export interface DebugLaunchConfig {
  type: "python";
  request: "launch";
  name: string;
  program: string;
  cwd: string;
  python: string;
  /** internalConsole: program stdout/stderr arrive as DAP output events. */
  console: "internalConsole";
  justMyCode: boolean;
  stopOnEntry: boolean;
  env?: Record<string, string>;
  args?: string[];
}

export function buildLaunchConfig(
  program: string,
  cwd: string,
  python: string,
): DebugLaunchConfig {
  return {
    type: "python",
    request: "launch",
    name: `Debug ${program.split(/[\\/]/).pop() ?? program}`,
    program,
    cwd,
    python,
    console: "internalConsole",
    justMyCode: true,
    stopOnEntry: false,
  };
}

/* ---------------- DAP wire types (subset we use) ---------------- */

export interface DapStackFrame {
  id: number;
  name: string;
  source?: { name?: string; path?: string };
  line: number;
  column: number;
}
export interface DapScope {
  name: string;
  variablesReference: number;
  expensive: boolean;
}
export interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
}
export interface StoppedEvent {
  reason: string;
  threadId?: number;
  allThreadsStopped?: boolean;
  text?: string;
}
export interface OutputEvent {
  category?: string;
  output: string;
}
export interface ExitedEvent {
  exitCode: number;
}

interface DapMessage {
  seq: number;
  type: "request" | "response" | "event";
  command?: string;
  event?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  body?: unknown;
  arguments?: unknown;
}

interface Pending {
  resolve: (body: never) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

type EventHandler = (body: never) => void;

export class DapClient {
  private seq = 0;
  private pending = new Map<number, Pending>();
  private handlers = new Map<string, Set<EventHandler>>();
  private unsubscribes: (() => void)[] = [];
  private disposed = false;

  constructor(private transport: MessageTransport) {
    this.unsubscribes.push(
      transport.onMessage((msg) => this.handle(msg as DapMessage)),
      transport.onClose(() => this.failAll(new Error("Debug adapter connection closed"))),
    );
  }

  on<E>(event: string, handler: (body: E) => void): () => void {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler as EventHandler);
    this.handlers.set(event, set);
    return () => set.delete(handler as EventHandler);
  }

  request<T>(command: string, args?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.disposed) return Promise.reject(new Error("DAP client disposed"));
    const seq = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(seq);
              reject(new Error(`DAP request timed out: ${command}`));
            }, timeoutMs)
          : null;
      this.pending.set(seq, { resolve: resolve as (b: never) => void, reject, timer });
      void Promise.resolve(
        this.transport.send({ seq, type: "request", command, arguments: args }),
      ).catch((err: unknown) => {
        this.pending.delete(seq);
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async initialize(): Promise<void> {
    await this.request("initialize", {
      clientID: "pyforge",
      clientName: "PyForge",
      adapterID: "python",
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsRunInTerminalRequest: false,
    });
  }

  /**
   * Launch and configure in the order DAP requires: the launch response may
   * not arrive until after the `initialized` event, so breakpoints and
   * configurationDone are sent from the event handler, not after awaiting
   * launch. Resolves once the program is running (or stopped at a
   * breakpoint / entry).
   */
  async launchAndConfigure(
    config: DebugLaunchConfig,
    breakpoints: Record<string, number[]>,
  ): Promise<void> {
    const configured = new Promise<void>((resolve, reject) => {
      const off = this.on("initialized", () => {
        off();
        void (async () => {
          try {
            for (const [path, lines] of Object.entries(breakpoints)) {
              if (lines.length > 0) await this.setBreakpoints(path, lines);
            }
            await this.request("configurationDone");
            resolve();
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        })();
      });
    });
    const launch = this.request("launch", config, 60_000);
    // If launch fails before `initialized`, surface that instead of hanging.
    await Promise.race([
      Promise.all([launch, configured]).then(() => undefined),
      launch.then(
        () => configured,
        (err: unknown) => {
          throw err;
        },
      ),
    ]);
  }

  async setBreakpoints(path: string, lines: number[]): Promise<void> {
    await this.request("setBreakpoints", {
      source: { path, name: path.split(/[\\/]/).pop() },
      breakpoints: lines.map((line) => ({ line })),
      lines,
    });
  }

  continue_(threadId: number): Promise<void> {
    return this.request("continue", { threadId });
  }
  next(threadId: number): Promise<void> {
    return this.request("next", { threadId });
  }
  stepIn(threadId: number): Promise<void> {
    return this.request("stepIn", { threadId });
  }
  stepOut(threadId: number): Promise<void> {
    return this.request("stepOut", { threadId });
  }
  pause(threadId: number): Promise<void> {
    return this.request("pause", { threadId });
  }

  async threads(): Promise<{ id: number; name: string }[]> {
    const body = await this.request<{ threads: { id: number; name: string }[] }>("threads");
    return body.threads;
  }

  async stackTrace(threadId: number): Promise<DapStackFrame[]> {
    const body = await this.request<{ stackFrames: DapStackFrame[] }>("stackTrace", {
      threadId,
      startFrame: 0,
      levels: 50,
    });
    return body.stackFrames;
  }

  async scopes(frameId: number): Promise<DapScope[]> {
    const body = await this.request<{ scopes: DapScope[] }>("scopes", { frameId });
    return body.scopes;
  }

  async variables(variablesReference: number): Promise<DapVariable[]> {
    const body = await this.request<{ variables: DapVariable[] }>("variables", {
      variablesReference,
    });
    return body.variables;
  }

  async disconnect(): Promise<void> {
    try {
      await this.request("disconnect", { terminateDebuggee: true }, 5_000);
    } catch {
      /* adapter may already be gone */
    }
    this.dispose();
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribes.forEach((u) => u());
    this.failAll(new Error("DAP client disposed"));
  }

  private failAll(err: Error): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }

  private handle(msg: DapMessage): void {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "response" && msg.request_seq !== undefined) {
      const pending = this.pending.get(msg.request_seq);
      if (!pending) return;
      this.pending.delete(msg.request_seq);
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.success) {
        pending.resolve(msg.body as never);
      } else {
        const detail =
          (msg.body as { error?: { format?: string } } | undefined)?.error?.format ??
          msg.message ??
          "request failed";
        pending.reject(new Error(`${msg.command ?? "DAP"}: ${detail}`));
      }
      return;
    }
    if (msg.type === "event" && msg.event) {
      this.handlers.get(msg.event)?.forEach((h) => h(msg.body as never));
      return;
    }
    if (msg.type === "request" && msg.command) {
      // Reverse requests (e.g. runInTerminal): we declared no support, so
      // decline politely rather than leaving the adapter hanging.
      void this.transport.send({
        seq: ++this.seq,
        type: "response",
        request_seq: msg.seq,
        command: msg.command,
        success: false,
        message: `PyForge does not support ${msg.command}`,
      });
    }
  }
}

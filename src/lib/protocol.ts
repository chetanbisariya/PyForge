/**
 * Pure protocol core shared by the Pyright LSP client and the debugpy DAP
 * client: Content-Length framing (used by both LSP and DAP) plus a small
 * JSON-RPC 2.0 client. No DOM, Monaco, or Tauri imports — this module is
 * unit-tested directly and is also what the Node smoke tests
 * (scripts/smoke-protocols.ts) drive against the real servers.
 *
 * On desktop, the Rust bridge (src-tauri/src/commands/protocol.rs) performs
 * the same framing on the child process pipes and exchanges whole JSON
 * messages with the frontend over Tauri events/commands, so the clients
 * below only ever see parsed messages regardless of transport.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Encode one message as a Content-Length framed byte block. */
export function encodeFrame(message: unknown): Uint8Array {
  const body = encoder.encode(JSON.stringify(message));
  const header = encoder.encode(`Content-Length: ${body.length}\r\n\r\n`);
  const out = new Uint8Array(header.length + body.length);
  out.set(header, 0);
  out.set(body, header.length);
  return out;
}

/**
 * Incremental decoder for Content-Length framed streams. Feed arbitrary
 * chunks (split headers, split bodies, several messages at once, multi-byte
 * UTF-8 split across chunks) and get back every complete parsed message.
 */
export class FrameDecoder {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): unknown[] {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;

    const messages: unknown[] = [];
    for (;;) {
      const headerEnd = indexOfHeaderEnd(this.buffer);
      if (headerEnd === -1) break;
      const headerText = decoder.decode(this.buffer.subarray(0, headerEnd.index));
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        throw new Error(`Missing Content-Length header: ${headerText}`);
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd.index + headerEnd.length;
      if (this.buffer.length < bodyStart + length) break;
      const body = decoder.decode(this.buffer.subarray(bodyStart, bodyStart + length));
      this.buffer = this.buffer.slice(bodyStart + length);
      messages.push(JSON.parse(body) as unknown);
    }
    return messages;
  }

  /** Bytes still buffered (incomplete message), for diagnostics/tests. */
  get pendingBytes(): number {
    return this.buffer.length;
  }
}

function indexOfHeaderEnd(buf: Uint8Array): { index: number; length: number } | -1 {
  for (let i = 0; i + 3 < buf.length; i += 1) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
      return { index: i, length: 4 };
    }
  }
  for (let i = 0; i + 1 < buf.length; i += 1) {
    if (buf[i] === 10 && buf[i + 1] === 10) return { index: i, length: 2 };
  }
  return -1;
}

/**
 * A bidirectional channel of whole protocol messages. Implementations:
 * Tauri event/command bridge (desktop), Node child-process stdio (smoke
 * tests), and in-memory fakes (unit tests).
 */
export interface MessageTransport {
  send(message: unknown): void | Promise<void>;
  onMessage(handler: (message: unknown) => void): () => void;
  onClose(handler: () => void): () => void;
  close(): void | Promise<void>;
}

/* ---------------- JSON-RPC 2.0 (LSP) ---------------- */

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface PendingRequest {
  resolve: (value: never) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export type NotificationHandler = (params: never) => void;
export type ServerRequestHandler = (params: never) => Promise<unknown> | unknown;

export class JsonRpcClient {
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private notifications = new Map<string, Set<NotificationHandler>>();
  private serverRequests = new Map<string, ServerRequestHandler>();
  private unsubscribes: (() => void)[] = [];
  private disposed = false;

  constructor(private transport: MessageTransport) {
    this.unsubscribes.push(
      transport.onMessage((msg) => this.handle(msg)),
      transport.onClose(() => this.failAll(new Error("Connection closed"))),
    );
  }

  request<T>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.disposed) return Promise.reject(new Error("Client disposed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`Request timed out: ${method}`));
            }, timeoutMs)
          : null;
      this.pending.set(id, {
        resolve: resolve as (value: never) => void,
        reject,
        timer,
      });
      void Promise.resolve(
        this.transport.send({ jsonrpc: "2.0", id, method, params }),
      ).catch((err: unknown) => {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  notify(method: string, params?: unknown): void {
    void this.transport.send({ jsonrpc: "2.0", method, params });
  }

  onNotification<P>(method: string, handler: (params: P) => void): () => void {
    const set = this.notifications.get(method) ?? new Set();
    set.add(handler as NotificationHandler);
    this.notifications.set(method, set);
    return () => set.delete(handler as NotificationHandler);
  }

  /** Answer requests the server sends us (e.g. workspace/configuration). */
  onServerRequest<P>(method: string, handler: (params: P) => Promise<unknown> | unknown): void {
    this.serverRequests.set(method, handler as ServerRequestHandler);
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribes.forEach((u) => u());
    this.failAll(new Error("Client disposed"));
  }

  private failAll(err: Error): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }

  private handle(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const msg = raw as {
      id?: number | string;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: JsonRpcError;
    };
    if (msg.method && msg.id !== undefined) {
      // Server → client request.
      const handler = this.serverRequests.get(msg.method);
      const reply = (payload: Record<string, unknown>) =>
        void this.transport.send({ jsonrpc: "2.0", id: msg.id, ...payload });
      if (!handler) {
        reply({ error: { code: -32601, message: `Method not found: ${msg.method}` } });
        return;
      }
      Promise.resolve()
        .then(() => handler(msg.params as never))
        .then((result) => reply({ result: result ?? null }))
        .catch((err: unknown) =>
          reply({
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : String(err),
            },
          }),
        );
      return;
    }
    if (msg.method) {
      this.notifications.get(msg.method)?.forEach((h) => h(msg.params as never));
      return;
    }
    if (typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(`${msg.error.message} (code ${msg.error.code})`));
      } else {
        pending.resolve(msg.result as never);
      }
    }
  }
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Readable, Writable } from "node:stream";

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer?: NodeJS.Timeout;
};

export interface RpcHandlers {
  onRequest(method: string, params: unknown): Promise<unknown>;
  onNotification(method: string, params: unknown): void;
}

export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number | string, Pending>();
  private buf = "";
  private closed = false;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly h: RpcHandlers,
  ) {
    input.setEncoding("utf8");
    input.on("data", (c: string) => this.onData(c));
    input.on("end", () => this.fail(new Error("agent closed its output")));
    input.on("close", () => this.fail(new Error("agent closed its output")));
    output.on("error", () => undefined);
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (m.method !== undefined) {
      const method = String(m.method);
      if (m.id === undefined || m.id === null) {
        try {
          this.h.onNotification(method, m.params);
        } catch {
        }
        return;
      }
      const id = m.id as number | string;
      this.h
        .onRequest(method, m.params)
        .then((result) => this.write({ jsonrpc: "2.0", id, result: result ?? null }))
        .catch((e: unknown) => {
          const err =
            e instanceof RpcError
              ? { code: e.code, message: e.message }
              : { code: -32603, message: e instanceof Error ? e.message : "internal error" };
          this.write({ jsonrpc: "2.0", id, error: err });
        });
      return;
    }
    if (m.id === undefined) return;
    const p = this.pending.get(m.id as number | string);
    if (!p) return;
    this.pending.delete(m.id as number | string);
    if (p.timer) clearTimeout(p.timer);
    const err = m.error as { code?: number; message?: string; data?: unknown } | undefined;
    if (err) p.reject(new RpcError(err.code ?? -32000, err.message ?? "error", err.data));
    else p.resolve(m.result);
  }

  private write(msg: unknown): void {
    if (this.closed) return;
    this.output.write(JSON.stringify(msg) + "\n");
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) return Promise.reject(new Error("connection closed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { resolve: resolve as (v: unknown) => void, reject };
      if (timeoutMs)
        p.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      this.pending.set(id, p);
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private fail(e: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
  }

  close(): void {
    this.fail(new Error("connection closed"));
  }
}

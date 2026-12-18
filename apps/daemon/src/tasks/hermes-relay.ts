// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import type { HostFailureReason } from "@baoboo/protocol";
import { registerOwnSecret } from "../core/own-secrets.js";

export interface RelayUpstream {
  baseUrl: string;
  apiKey: string;
}

export interface RelayFailure {
  status: number;
  reason: HostFailureReason;
}

export interface HermesRelay {
  port: number;
  token: string;
  forwarded(): number;
  refused(): ReadonlyArray<{ method: string; path: string }>;
  firstFailure(): RelayFailure | undefined;
  close(): Promise<void>;
}

export function providerFailure(status: number): HostFailureReason | undefined {
  if (status >= 200 && status < 400) return undefined;
  if (status === 0) return "no_network";
  if (status === 401 || status === 403) return "signed_out";
  if (status === 402) return "usage_exhausted";
  if (status === 429) return "rate_limited";
  if (status === 404) return "model_unavailable";
  if (status >= 500) return "provider_down";
  return "host_error";
}

export function checkUpstream(baseUrl: string): URL {
  const u = new URL(baseUrl);
  const loop = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loop))
    throw new Error("the provider endpoint must be https");
  if (u.username || u.password || u.search || u.hash)
    throw new Error("the provider endpoint must be a plain base URL");
  return u;
}

const MAX_BODY = 32 * 1024 * 1024;

const HEADER_TIMEOUT_MS = 180_000;
const MAX_RESPONSE = 64 * 1024 * 1024;

export async function startHermesRelay(o: {
  upstream: RelayUpstream;
  fetchImpl?: typeof fetch;
  headerTimeoutMs?: number;
  maxResponseBytes?: number;
}): Promise<HermesRelay> {
  const inflight = new Set<AbortController>();
  const headerTimeout = o.headerTimeoutMs ?? HEADER_TIMEOUT_MS;
  const maxResponse = o.maxResponseBytes ?? MAX_RESPONSE;
  const base = checkUpstream(o.upstream.baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const token = `baoboo-relay-${crypto.randomBytes(24).toString("hex")}`;
  registerOwnSecret(token);
  const doFetch = o.fetchImpl ?? fetch;
  let forwarded = 0;
  const refused: Array<{ method: string; path: string }> = [];
  let failure: RelayFailure | undefined;
  const note = (status: number): void => {
    const reason = providerFailure(status);
    if (reason && !failure) failure = { status, reason };
  };
  const tokenOk = (h: string | undefined): boolean => {
    const want = Buffer.from(`Bearer ${token}`);
    const got = Buffer.from(h ?? "");
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };

  const server = http.createServer((req, res) => {
    const method = req.method ?? "";
    const p = (req.url ?? "").split("?")[0] ?? "";
    const allowed =
      (method === "POST" && p === "/v1/chat/completions") ||
      (method === "GET" && p === "/v1/models");
    if (!allowed || !tokenOk(req.headers.authorization)) {
      refused.push({ method, path: p.slice(0, 200) });
      req.resume();
      res.writeHead(allowed ? 401 : 404, { "content-type": "application/json" });
      res.end('{"error":{"message":"not available"}}');
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) {
        res.writeHead(413).end();
        return;
      }
      const target = `${base.origin}${basePath}${p.slice("/v1".length)}`;
      const headers: Record<string, string> = {
        authorization: `Bearer ${o.upstream.apiKey}`,
        accept: String(req.headers.accept ?? "application/json"),
      };
      if (method === "POST") headers["content-type"] = "application/json";
      forwarded += 1;
      const ac = new AbortController();
      inflight.add(ac);
      const done = (): void => {
        inflight.delete(ac);
      };
      res.on("close", () => {
        if (!res.writableFinished) ac.abort();
        done();
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, headerTimeout);
      void (async () => {
        let up: Response;
        try {
          up = await doFetch(target, {
            method,
            headers,
            ...(method === "POST" ? { body: Buffer.concat(chunks) } : {}),
            redirect: "error",
            signal: ac.signal,
          });
        } catch {
          clearTimeout(timer);
          note(0);
          if (!res.headersSent && !res.destroyed)
            res.writeHead(timedOut ? 504 : 502, { "content-type": "application/json" });
          if (!res.destroyed) res.end('{"error":{"message":"the provider could not be reached"}}');
          done();
          return;
        }
        clearTimeout(timer);
        note(up.status);
        if (res.destroyed) {
          ac.abort();
          return;
        }
        res.writeHead(up.status, {
          "content-type": up.headers.get("content-type") ?? "application/json",
        });
        if (!up.body) {
          res.end();
          return;
        }
        let sent = 0;
        Readable.fromWeb(up.body as import("node:stream/web").ReadableStream)
          .on("data", function (this: Readable, c: Buffer) {
            sent += c.length;
            if (sent > maxResponse) {
              ac.abort();
              this.destroy();
              res.destroy();
            }
          })
          .on("error", () => res.destroy())
          .pipe(res);
      })();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("the relay has no port");
  return {
    port: addr.port,
    token,
    forwarded: () => forwarded,
    refused: () => [...refused],
    firstFailure: () => failure,
    close: () =>
      new Promise<void>((resolve) => {
        for (const ac of inflight) ac.abort();
        inflight.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

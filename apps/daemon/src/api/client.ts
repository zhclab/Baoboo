// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { INSTANCE_HEADER } from "@baoboo/protocol";
import type { z } from "zod";
import { ApiError, DaemonOfflineError, errorFromResponse, localError } from "./errors.js";
import type { TokenProvider } from "./auth.js";
import { newId } from "../core/util.js";
import { versionInfo } from "../version.js";
import { serverAddress } from "../core/config.js";
import { maskOutgoing, maskOutgoingQuery } from "./outgoing.js";
import { ServerClock } from "../core/server-clock.js";

export interface ApiClientOptions {
  baseUrl: string;
  clientName?: string;
  fetch?: typeof fetch;
  tokens?: TokenProvider;
  maxRetries?: number;
  retryBaseMs?: number;
  retryCapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onAgentKilled?: () => void;
  requestTimeoutMs?: number;
  clock?: ServerClock;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export interface RequestOptions<S extends z.ZodType | undefined> {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  auth?: boolean;
  ownersText?: boolean;
  hidePaths?: boolean;
  maskedBefore?: number;
  computerMarks?: boolean;
  idempotent?: boolean | string;
  headers?: Record<string, string>;
  schema?: S;
  maxRetries?: number;
  signal?: AbortSignal;
  beforeSend?: (waiter: { since?: number; over?: boolean }) => boolean | "busy";
  beforeSendBoundMs?: number;
  retryIf?: (e: ApiError) => boolean;
}

export interface AskTicketHook {
  headers(method: string, path: string, body: unknown): Record<string, string>;
  seen(method: string, path: string, json: unknown): void;
  refused(method: string, path: string, status: number): void;
  forget(wakeId: string): void;
}

export interface ApiResponse<T> {
  data: T;
  status: number;
  headers: Headers;
}

export class ApiClient {
  readonly baseUrl: string;
  private tokens: TokenProvider | undefined;
  private readonly doFetch: typeof fetch;
  private readonly o: ApiClientOptions;
  private readonly closing = new AbortController();
  readonly clock: ServerClock;

  constructor(opts: ApiClientOptions) {
    this.o = opts;
    this.baseUrl = serverAddress(opts.baseUrl);
    this.tokens = opts.tokens;
    this.doFetch = opts.fetch ?? fetch;
    this.clock = opts.clock ?? new ServerClock();
  }

  setTokenProvider(t: TokenProvider): void {
    this.tokens = t;
  }

  private instance: string | undefined;
  setInstance(id: string): void {
    this.instance = id;
  }
  private instanceSource: (() => string | undefined) | undefined;
  setInstanceSource(fn: () => string | undefined): void {
    this.instanceSource = fn;
  }

  private askTickets: AskTicketHook | undefined;
  setAskTickets(h: AskTicketHook): void {
    this.askTickets = h;
  }
  forgetAskTicket(wakeId: string): void {
    this.askTickets?.forget(wakeId);
  }

  async request<S extends z.ZodType | undefined = undefined>(
    method: string,
    path: string,
    opts: RequestOptions<S> = {},
  ): Promise<ApiResponse<S extends z.ZodType ? z.infer<S> : unknown>> {
    if (this.closing.signal.aborted)
      throw localError(
        "client_closed",
        "Baoboo closed its connection to the server, so this was not done. Tell the requester it could not be confirmed, and check the chat before trying again.",
      );
    const maxRetries = opts.maxRetries ?? this.o.maxRetries ?? 3;
    const idemKey =
      opts.idempotent === true
        ? newId()
        : typeof opts.idempotent === "string"
          ? opts.idempotent
          : undefined;
    if (opts.body !== undefined)
      opts = {
        ...opts,
        body: maskOutgoing(method, path, opts.body, {
          ownersText: opts.ownersText === true,
          maskedBefore: opts.maskedBefore,
          computerMarks: opts.computerMarks === true,
          hidePaths: opts.hidePaths === true,
        }),
      };
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(maskOutgoingQuery(opts.query ?? {}, method, path)))
      if (v !== undefined) url.searchParams.set(k, String(v));
    const useAuth = opts.auth !== false;

    let attempt = 0;
    let refreshed = false;
    for (;;) {
      try {
        const res = await this.once(method, url, opts, idemKey, useAuth, refreshed);
        return res as ApiResponse<S extends z.ZodType ? z.infer<S> : unknown>;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if (e.code === "agent_killed") this.o.onAgentKilled?.();
        if (
          useAuth &&
          this.tokens &&
          !refreshed &&
          (e.code === "token_expired" || e.code === "unauthenticated")
        ) {
          refreshed = true;
          continue;
        }
        const stop = opts.signal
          ? AbortSignal.any([opts.signal, this.closing.signal])
          : this.closing.signal;
        if (!e.retryable || attempt >= maxRetries || stop.aborted || opts.retryIf?.(e) === false)
          throw e;
        const delay = e.retryAfterMs ?? this.backoff(attempt);
        attempt++;
        await this.pause(delay, stop);
        if (stop.aborted) throw e;
      }
    }
  }

  private pause(ms: number, signal: AbortSignal): Promise<void> {
    if (this.o.sleep) return this.o.sleep(ms);
    return new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(t);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const t = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  close(): void {
    this.closing.abort();
  }

  private backoff(attempt: number): number {
    const base = this.o.retryBaseMs ?? 500;
    const cap = this.o.retryCapMs ?? 8000;
    return Math.floor((this.o.random ?? Math.random)() * Math.min(cap, base * 2 ** attempt));
  }

  private async once(
    method: string,
    url: URL,
    opts: RequestOptions<z.ZodType | undefined>,
    idemKey: string | undefined,
    useAuth: boolean,
    forceRefresh: boolean,
  ): Promise<ApiResponse<unknown>> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "baoboo-client": this.o.clientName ?? `baoboo-daemon/${versionInfo().version}`,
      ...opts.headers,
    };
    const instance = this.instance ?? this.instanceSource?.();
    if (instance) headers[INSTANCE_HEADER] = instance;
    if (useAuth) {
      if (!this.tokens)
        throw localError(
          "unauthenticated",
          "Baoboo is not signed in on this computer. Tell the owner to run `baoboo setup`.",
        );
      const t = await this.tokens.getToken(forceRefresh);
      headers.authorization = `Bearer ${t.accessToken}`;
    }
    if (idemKey) headers["idempotency-key"] = idemKey;
    if (this.askTickets)
      Object.assign(headers, this.askTickets.headers(method, url.pathname, opts.body));
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers["content-type"] = "application/json";
    }

    let res: Response;
    const timeout = AbortSignal.timeout(this.o.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    const limit = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    if (opts.beforeSend) {
      const waiter: { since?: number; over?: boolean } = {};
      const end = Date.now() + (opts.beforeSendBoundMs ?? 15_000);
      let ok = opts.beforeSend(waiter);
      while (ok === "busy") {
        await new Promise((r) => setTimeout(r, 25));
        if (Date.now() >= end) waiter.over = true;
        ok = opts.beforeSend(waiter);
        if (ok === "busy" && waiter.over) ok = false;
      }
      if (!ok)
        throw localError(
          "forbidden",
          "Not sent: Baoboo stopped this message just before sending. Tell the requester it was not sent and to try again; if it repeats, the owner can run `baoboo status`.",
        );
    }
    try {
      res = await this.doFetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: limit,
      });
    } catch (e) {
      throw new DaemonOfflineError(e);
    }
    this.clock.noteIso(res.headers.get("date"), Date.now(), true);
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      throw new DaemonOfflineError(e);
    }
    if (res.status >= 300 && res.status < 400) {
      return { data: undefined, status: res.status, headers: res.headers };
    }
    if (!res.ok) {
      this.askTickets?.refused(method, url.pathname, res.status);
      throw errorFromResponse(res.status, text, res.headers.get("retry-after"));
    }
    let json: unknown = undefined;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new ApiError({
          code: "internal",
          message:
            "Baoboo got an answer it could not read. Tell the requester the action could not be confirmed, and check the chat before trying again.",
          retryable: false,
          status: res.status,
        });
      }
    }
    this.askTickets?.seen(method, url.pathname, json);
    if (opts.schema) {
      const parsed = opts.schema.safeParse(json);
      if (!parsed.success) {
        throw new ApiError({
          code: "internal",
          message:
            "Baoboo got an answer it could not read. Tell the requester the action could not be confirmed, and check the chat before trying again.",
          retryable: false,
          status: res.status,
        });
      }
      json = parsed.data;
    }
    return { data: json, status: res.status, headers: res.headers };
  }
}

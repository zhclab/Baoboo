// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ApiErrorSchema } from "@baoboo/protocol";
import { classifyNetworkFailure, errorMessage } from "../core/util.js";

export class ApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status: number;
  readonly retryAfterMs?: number;
  readonly details?: Record<string, unknown>;
  readonly fromServer: boolean;

  constructor(init: {
    code: string;
    message: string;
    retryable: boolean;
    status: number;
    retryAfterMs?: number;
    details?: Record<string, unknown>;
    fromServer?: boolean;
  }) {
    super(init.message);
    this.name = "ApiError";
    this.code = init.code;
    this.retryable = init.retryable;
    this.status = init.status;
    this.retryAfterMs = init.retryAfterMs;
    this.details = init.details;
    this.fromServer = init.fromServer === true;
  }

  toBody(): { v: 1; error: { code: string; message: string; retryable: boolean } } {
    return { v: 1, error: { code: this.code, message: this.message, retryable: this.retryable } };
  }
}

export function serverSays(e: unknown, ...codes: string[]): boolean {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== "string" || !codes.includes(code)) return false;
  return !(e instanceof ApiError && !e.fromServer);
}

export class DaemonOfflineError extends ApiError {
  readonly mayHaveArrived: boolean;
  readonly what: string;
  readonly knownCause: boolean;
  constructor(cause: unknown) {
    const f = classifyNetworkFailure(cause);
    const what = f?.words ?? errorMessage(cause);
    super({
      code: "daemon_offline",
      message:
        "Baoboo couldn't confirm the result. If you were looking something up, try again. If you tried to send or change something, check whether it went through first.",
      retryable: true,
      status: 0,
    });
    this.name = "DaemonOfflineError";
    this.what = what;
    this.knownCause = f !== undefined && f !== null;
    this.mayHaveArrived = f?.mayHaveArrived ?? true;
  }
}

export function localError(code: string, message: string, retryable = false): ApiError {
  return new ApiError({ code, message, retryable, status: 0 });
}

export function errorFromResponse(
  status: number,
  bodyText: string,
  retryAfterHeader: string | null,
): ApiError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    parsed = undefined;
  }
  const env = ApiErrorSchema.safeParse(parsed);
  if (env.success) {
    const e = env.data.error;
    const hdr = retryAfterHeader ? Number(retryAfterHeader) * 1000 : undefined;
    return new ApiError({
      code: e.code,
      message: e.message,
      retryable: e.retryable,
      status,
      retryAfterMs: e.retry_after_ms ?? (Number.isFinite(hdr) ? hdr : undefined),
      details: e.details,
      fromServer: true,
    });
  }
  const retryable = status >= 500 || status === 429;
  return new ApiError({
    code:
      status === 503
        ? "unavailable"
        : status >= 500
          ? "internal"
          : status === 401
            ? "unauthenticated"
            : status === 404
              ? "not_found"
              : "bad_request",
    message: `Baoboo got an unexpected answer from the server (HTTP ${status}).${retryable ? " Try again in a moment." : ""}`,
    retryable,
    status,
  });
}

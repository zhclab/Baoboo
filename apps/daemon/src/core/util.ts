// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { v7 as uuidv7 } from "uuid";
import { reconnectDelayMs } from "@baoboo/protocol";

export const newId = (): string => uuidv7();
export const isUuid = (s: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const sleepUnless = (ms: number, signal: AbortSignal): Promise<void> =>
  signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) => {
        const done = (): void => {
          clearTimeout(t);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const t = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
      });
export const nowIso = (): string => new Date().toISOString();

export const backoffDelay = reconnectDelayMs;

export interface NetworkFailure {
  words: string;
  mayHaveArrived: boolean;
}

const NO_ANSWER = "the server did not answer in time";
const CODES: ReadonlyArray<[RegExp, NetworkFailure]> = [
  [
    /^(ENOTFOUND|EAI_AGAIN)$/,
    {
      words: "the server's address could not be found (this computer may be offline)",
      mayHaveArrived: false,
    },
  ],
  [/^ECONNREFUSED$/, { words: "the server refused the connection", mayHaveArrived: false }],
  [
    /^UND_ERR_CONNECT_TIMEOUT$/,
    { words: "the server could not be reached in time", mayHaveArrived: false },
  ],
  [
    /^(ENETUNREACH|EHOSTUNREACH|ENETDOWN)$/,
    {
      words: "this computer has no connection to the server (it may be offline)",
      mayHaveArrived: false,
    },
  ],
  [
    /CERT|SSL|TLS|SIGNATURE/i,
    {
      words:
        "the server's security certificate was not accepted (a proxy, or a wrong date on this computer, can cause this)",
      mayHaveArrived: false,
    },
  ],
  [
    /^(ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/,
    { words: NO_ANSWER, mayHaveArrived: true },
  ],
  [
    /^(ECONNRESET|UND_ERR_SOCKET|EPIPE|UND_ERR_CLOSED)$/,
    { words: "the connection was cut off", mayHaveArrived: true },
  ],
];

export function classifyNetworkFailure(e: unknown): NetworkFailure | undefined {
  if (!(e instanceof Error)) return undefined;
  if (e.name === "TimeoutError") return { words: NO_ANSWER, mayHaveArrived: true };
  if (e.name === "AbortError")
    return /timeout/i.test(e.message)
      ? { words: NO_ANSWER, mayHaveArrived: true }
      : { words: "the request was stopped before the server answered", mayHaveArrived: true };
  if (!(e instanceof TypeError) || !/^fetch failed\b/.test(e.message)) return undefined;
  const cause = (e as { cause?: unknown }).cause;
  const inner =
    cause instanceof Error && cause.name !== "Error" ? classifyNetworkFailure(cause) : undefined;
  if (inner) return inner;
  const code = String((cause as { code?: unknown } | null | undefined)?.code ?? "");
  for (const [re, f] of CODES) if (re.test(code)) return f;
  return { words: "the connection to the server failed", mayHaveArrived: true };
}

export function networkFailure(e: unknown): string | undefined {
  return classifyNetworkFailure(e)?.words;
}

export function errorMessage(e: unknown): string {
  return networkFailure(e) ?? (e instanceof Error ? e.message : String(e));
}

export const oneLine = (s: string): string =>
  s.replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, "?");

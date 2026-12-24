// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CONNECT_SAME_AI } from "./reconnect.js";
import { ApiError, DaemonOfflineError } from "../api/errors.js";
import { errorMessage } from "./util.js";

export function canShowLocalAiSelectors(o: {
  command?: string;
  args: readonly string[];
  terminal: boolean;
  ownerTerminal: () => boolean;
}): boolean {
  if (
    !o.terminal ||
    o.command !== "share" ||
    o.args.some((arg) => /^--(?:json|report|this-conversation)(?:=|$)/.test(arg))
  )
    return false;
  try {
    return o.ownerTerminal();
  } catch {
    return false;
  }
}

const BY_CODE: Record<string, string> = {
  daemon_offline:
    "Baoboo can't reach its server right now. Check your internet connection, then try again.",
  network_error:
    "Baoboo can't reach its server right now. Check your internet connection, then try again.",
  unavailable: "Baoboo is unavailable right now. Try again in a few minutes.",
  internal: "Something went wrong on Baoboo's side. Try again in a few minutes.",
  unauthenticated: `Baoboo couldn't sign in from this computer. To check it, run:\n  baoboo doctor\nIf the Baoboo app shows the connection was removed, ${CONNECT_SAME_AI}`,
  device_revoked: `This computer was removed from that AI in Baoboo. To use the same AI here, ${CONNECT_SAME_AI}`,
  forbidden:
    "Baoboo couldn't do that. If a reason is shown below, follow it. Otherwise run this to check this computer:\n  baoboo doctor",
  not_found:
    "Baoboo couldn't find what this command asked for. Check the AI or computer in the Baoboo app, then try again.",
  upgrade_required:
    "This copy of Baoboo is too old to connect. To update it, run:\n  baoboo update\nIf you installed Baoboo as a Mac app, open the Baoboo menu and choose Check for Updates instead.",
  device_not_confirmed:
    "This computer is still waiting for you to confirm it. Confirm it on your AI's page in the Baoboo app, then run the command again.",
};

export function waitPhrase(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return undefined;
  const text = rateLimitText(ms);
  return /^Too many tries\. Try again in (.+)\.$/.exec(text)?.[1];
}

function rateLimitText(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0)
    return "Too many tries. Wait a little, then try again.";
  let seconds = Math.ceil(ms / 1_000);
  if (seconds === 0) return "The wait is up. Run the command again.";
  const parts: string[] = [];
  for (const [unit, size] of [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
    ["second", 1],
  ] as const) {
    const count = Math.floor(seconds / size);
    if (count > 0) parts.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
    seconds %= size;
  }
  const wait = new Intl.ListFormat("en", { type: "conjunction" }).format(parts);
  return `Too many tries. Try again in ${wait}.`;
}

function knownErrorText(e: unknown): string | undefined {
  if (!(e instanceof ApiError)) return undefined;
  if (e.code === "rate_limited") return rateLimitText(e.retryAfterMs);
  return BY_CODE[e.code];
}

const isPlainSentence = (m: string): boolean =>
  /^[A-Za-z]/.test(m) &&
  / /.test(m) &&
  !/\bHTTP \d{3}\b|\bE[A-Z]{3,}\b|\/v1\/|\bat .+:\d+:\d+|[a-z]+_[a-z_]+\b|\.json\b|\bJSON\b/.test(
    m,
  );

const RUNTIME = [
  TypeError,
  RangeError,
  ReferenceError,
  SyntaxError,
  EvalError,
  URIError,
  AggregateError,
];
const isRuntimeError = (e: unknown): boolean => {
  if (!(e instanceof Error)) return true;
  if (RUNTIME.some((k) => e instanceof k)) return true;
  if (e.name === "AbortError" || e.name === "TimeoutError") return true;
  const sys = e as { code?: unknown; syscall?: unknown; errno?: unknown };
  return (
    sys.syscall !== undefined ||
    typeof sys.errno === "number" ||
    (typeof sys.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(sys.code))
  );
};
const isConnectionError = (e: unknown): boolean =>
  e instanceof Error &&
  (e.name === "AbortError" ||
    e.name === "TimeoutError" ||
    (e instanceof TypeError && /^fetch failed$/i.test(e.message)) ||
    /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)$/.test(
      String((e as { code?: unknown }).code ?? ""),
    ));
const isCertificateError = (e: unknown): boolean => {
  const code = String((e as { code?: unknown } | null)?.code ?? "");
  const cause = String(((e as { cause?: { code?: unknown } } | null)?.cause ?? {}).code ?? "");
  return /CERT|SSL|TLS|SIGNATURE/i.test(code) || /CERT|SSL|TLS|SIGNATURE/i.test(cause);
};
export const isCertificateRefusal = (e: unknown): boolean =>
  e instanceof DaemonOfflineError && /security certificate was not accepted/.test(e.what);
const CERTIFICATE =
  "Baoboo couldn't verify its server. Check this computer's date and time. If they're right, run: baoboo doctor";
const CONNECTION =
  "Baoboo could not get an answer over the internet. Check your internet connection, then try again; if it keeps happening, run this to see what is wrong:\n  baoboo doctor";
const DOCTOR =
  "Baoboo could not finish this. Try again; if it happens again, run this to see what is wrong:\n  baoboo doctor";

const USAGE = /^usage: /i;

export function cliErrorText(e: unknown): string {
  if (e instanceof DaemonOfflineError) {
    if (isCertificateRefusal(e)) return CERTIFICATE;
    const neverSent = /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/.test(
      e.what,
    );
    if (e.mayHaveArrived && !neverSent) return e.message;
    return BY_CODE.daemon_offline!;
  }
  const raw = (e instanceof DaemonOfflineError ? e.what : errorMessage(e)).trim();
  if ((e as { code?: unknown } | null)?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const opt = /'?(--?[A-Za-z][\w-]*)/.exec(raw)?.[1];
    return `Baoboo doesn't know the option ${opt ?? "you typed"}. To see the options, run: baoboo --help`;
  }
  const byCode =
    knownErrorText(e) ?? (e instanceof ApiError && e.status >= 500 ? BY_CODE.internal : undefined);
  if (byCode) return raw && raw !== byCode ? `${byCode}\nDetails: ${raw}` : byCode;
  if (isCertificateError(e)) return CERTIFICATE;
  if (isConnectionError(e)) return `${CONNECTION}\nDetails: ${raw || "no message"}`;
  if (!isRuntimeError(e)) {
    if (USAGE.test(raw)) return `Usage: ${raw.slice(7)}`;
    if (isPlainSentence(raw)) return raw[0]!.toUpperCase() + raw.slice(1);
  }
  if (e instanceof ApiError) return DOCTOR;
  return `${DOCTOR}\nDetails: ${raw || "no message"}`;
}

export function failedText(lead: string, e: unknown): string {
  if (isCertificateRefusal(e) || isCertificateError(e)) return `${lead} ${CERTIFICATE}`;
  const raw = errorMessage(e).trim() || "no message";
  const code = e instanceof ApiError ? e.code : undefined;
  const known = knownErrorText(e);
  if (known && code !== "network_error" && code !== "daemon_offline")
    return `${lead} ${known}\nDetails: ${raw}`;
  const step =
    isConnectionError(e) || code === "network_error" || code === "daemon_offline"
      ? "Check your internet connection, then try again; if it keeps happening, run this to see what is wrong:\n  baoboo doctor"
      : "Try again; if it happens again, run this to see what is wrong:\n  baoboo doctor";
  return `${lead} ${step}\nDetails: ${raw}`;
}

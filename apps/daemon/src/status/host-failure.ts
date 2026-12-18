// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { HOST_FAILURES, type HostFailureReason } from "@baoboo/protocol";

export type HostKind = "claude-code" | "codex" | "agy" | "other";

export interface HostFailureInput {
  host: HostKind;
  code?: string | undefined;
  status?: number | null | undefined;
  text?: string | undefined;
  apiError?: string | undefined;
  spawnError?: string | undefined;
  signal?: string | null | undefined;
}

const MODEL_TEXT =
  /model is not supported|model .{0,80} is not supported|issue with the selected model|may not have access to it|not recognized as a known model|invalid model selection|model_not_found|unknown model|model .{0,40}does not exist/i;
const AUTH_TEXT =
  /not logged in|please run \/login|invalid api key|log ?in again|sign in again|authentication (?:failed|required)|unauthorized|\b401\b|token (?:has )?expired|refresh token|missing bearer/i;
const LIMIT_LINE = new RegExp(
  String.raw`^[ \t]*(?:You['’]ve hit your |You['’]ve reached your |You['’]re out of (?:extra )?usage|Your org is out of usage |Your organization is out of usage|Your seat type doesn['’]t include (?:extra )?usage|Your usage allocation has been disabled by your admin|Your group['’]s usage limit is set to |(?:Fable|Haiku|Mythos|Opus|Sonnet)(?: [^·\n]{1,40})? requires usage credits)`,
  "m",
);
const usageSays = (text: string): boolean => LIMIT_LINE.test(text) || USAGE_TEXT.test(text);
export const isUsageLimitText = usageSays;
const USAGE_TEXT =
  /usage limit|spend limit|out of (?:extra )?(?:usage|credits)|credit balance (?:is )?too low|limit reached|workspace is out of credits|quota/i;
const RATE_TEXT =
  /rate.?limit|\b429\b|too many requests|overloaded|\b529\b|temporarily limiting|try again (?:later|in)/i;
const NETWORK_TEXT =
  /waiting for network|connection refused|error sending request|connection error|ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNREFUSED|ECONNRESET|network is unreachable|could not resolve host|no route to host/i;
const OUTAGE_TEXT =
  /internal server error|service unavailable|bad gateway|gateway time-?out|\b50[0234]\b|api_error.{0,20}server/i;
const HOOK_TEXT =
  /blocked by (?:a )?hook|operation blocked by hook|blocked_by_hook|hook .{0,40}blocked/i;
const CONFIG_TEXT =
  /error loading config|failed to (?:parse|load|read) (?:the )?(?:config|settings)|invalid (?:config|settings)|config(?:uration)? (?:file )?(?:is )?invalid|unclosed table|unknown configuration field/i;
const SETUP_TEXT =
  /accept the (?:updated )?terms|finish (?:the )?setup|complete (?:the )?onboarding|update required|must update|please update to|requires a newer version|upgrade to continue using/i;
const FOLDER_TEXT = /operation not permitted|\bEPERM\b/i;
const DISK_TEXT = /no space left on device|ENOSPC|disk (?:is )?full|not enough (?:disk )?space/i;

function claudeCode(
  code: string,
  text: string,
  status: number | null | undefined,
): HostFailureReason | undefined {
  switch (code) {
    case "authentication_failed":
    case "oauth_org_not_allowed":
      return "signed_out";
    case "billing_error":
      return "usage_exhausted";
    case "rate_limit":
      return isPlanLimitText(text) || (USAGE_TEXT.test(text) && !/rate.?limit|too many/i.test(text))
        ? "usage_exhausted"
        : "rate_limited";
    case "model_not_found":
      return "model_unavailable";
    case "server_error":
      return RATE_TEXT.test(text) ? "rate_limited" : "provider_down";
    case "refusal":
      return "model_refused";
    case "invalid_request":
      return status === 404 || MODEL_TEXT.test(text) ? "model_unavailable" : undefined;
    default:
      return undefined;
  }
}

function codexCode(code: string): HostFailureReason | undefined {
  if (/credits_depleted|usage_limit_reached|usage_limit_exceeded/.test(code))
    return "usage_exhausted";
  if (/rate_limit/.test(code)) return "rate_limited";
  if (/unauthorized|auth/.test(code)) return "signed_out";
  if (/model_not_found|unsupported_model|model_not_supported/.test(code))
    return "model_unavailable";
  if (/internal_server_error|server_overloaded|service_unavailable/.test(code))
    return /overloaded/.test(code) ? "rate_limited" : "provider_down";
  return undefined;
}

export const PLAN_LIMIT_LINE = LIMIT_LINE;
const RATE_WORDS = /rate.?limit|too many requests/i;
export const isPlanLimitText = (text: string): boolean =>
  LIMIT_LINE.test(text) && !RATE_WORDS.test(text);

const HOST_FLAG_TEXT =
  /^\s*(?:error:\s*)?(?:unknown|unrecogni[sz]ed)\s+(?:option|argument)\b|^\s*error:\s*unexpected argument\b/im;

export function classifyHostText(text: string): HostFailureReason | undefined {
  if (!text) return undefined;
  if (isPlanLimitText(text)) return "usage_exhausted";
  if (DISK_TEXT.test(text)) return "disk_full";
  if (CONFIG_TEXT.test(text) || FOLDER_TEXT.test(text)) return "host_config";
  if (HOOK_TEXT.test(text)) return "hook_blocked";
  if (MODEL_TEXT.test(text)) return "model_unavailable";
  if (AUTH_TEXT.test(text) && !usageSays(text)) return "signed_out";
  if (RATE_TEXT.test(text) && !/usage limit|credit/i.test(text)) return "rate_limited";
  if (usageSays(text)) return "usage_exhausted";
  if (NETWORK_TEXT.test(text)) return "no_network";
  if (OUTAGE_TEXT.test(text)) return "provider_down";
  if (SETUP_TEXT.test(text)) return "host_needs_setup";
  if (HOST_FLAG_TEXT.test(text)) return "host_config";
  return undefined;
}

export function classifyHostFailure(i: HostFailureInput): HostFailureReason {
  if (i.spawnError !== undefined) {
    if (i.spawnError === "ENOENT") return "host_missing";
    if (i.spawnError === "ENOSPC") return "disk_full";
    if (i.spawnError === "EACCES" || i.spawnError === "EPERM") return "host_config";
    return "host_error";
  }
  const text = i.text ?? "";
  const code = i.code ?? "";
  if (i.apiError === "usage_limit_reached" && code !== "authentication_failed")
    return "usage_exhausted";
  const byCode =
    code === ""
      ? undefined
      : i.host === "claude-code"
        ? claudeCode(code, text, i.status)
        : i.host === "codex"
          ? codexCode(code)
          : undefined;
  if (byCode) return byCode;
  if (i.status === 404 && /model/i.test(text)) return "model_unavailable";
  if (i.status === 401) return "signed_out";
  if (i.status === 429 || i.status === 529)
    return isPlanLimitText(text) ? "usage_exhausted" : "rate_limited";
  if (typeof i.status === "number" && i.status >= 500 && !classifyHostText(text))
    return "provider_down";
  const byText = classifyHostText(text);
  if (byText) return byText;
  if (i.signal) return "host_stopped";
  return "host_error";
}

export const fullSentence = (r: HostFailureReason): string => HOST_FAILURES[r].full;

export function ownerLine(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const lines = text
    .split(/\r?\n/)
    .map((l) =>
      l
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(
          /\b(bearer|token|api[_-]?key|authorization|password|secret)\b(\s*[:=]?\s*)\S+/gi,
          "$1$2[hidden]",
        )
        .replace(/\b(sk|rk|pk)-[A-Za-z0-9_-]{8,}/g, "[hidden]")
        .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(
      (l) =>
        l.length > 0 &&
        !/^(reading additional input|waiting for authentication|or, paste)/i.test(l),
    );
  const pick =
    [...lines]
      .reverse()
      .find((l) => /error|fail|not |denied|limit|invalid|blocked|refused/i.test(l)) ??
    lines[lines.length - 1];
  if (!pick) return undefined;
  return pick.length > 200 ? `${pick.slice(0, 199)}…` : pick;
}

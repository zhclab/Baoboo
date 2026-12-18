// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { MCP_SERVER_NAME } from "@baoboo/protocol";
import { isHostFailureReason } from "@baoboo/protocol";
import {
  classifyCodexError,
  classifyErrorText,
  nextPlanSignals,
  planLimitReport,
  type PlanSignals,
} from "../markers.js";
import { classifyHostFailure, classifyHostText, ownerLine } from "../host-failure.js";
import type { StatusReport } from "../types.js";
import { failed, runStatus, unknownResult, type RunReason, type RunStatus } from "../lifecycle.js";
import { parseLine, type HostMapper } from "./types.js";
import { extractValue } from "../../adapters/extract.js";
import {
  exactVersion,
  isMeasuredVersion,
  type HostKey,
  type VersionRule,
} from "./host-versions.js";
import type { Extract } from "../../adapters/spec.js";

export function failureFrom(r: StatusReport, fallbackReason: RunReason = "host_error"): RunStatus {
  if (r.phase === "unreachable" && r.reason === "signed_out") return failed("signed_out");
  if (r.phase === "provider_limit") {
    if (r.reason !== "usage_exhausted") return failed("rate_limited");
    return r.resets_at
      ? { ...failed("usage_exhausted"), resetsAt: r.resets_at }
      : failed("usage_exhausted");
  }
  if (isHostFailureReason(r.reason) && r.reason !== "host_error") return failed(r.reason);
  return failed(fallbackReason);
}

export const NO_STATUS_RULE: ReadonlySet<string> = new Set([
  "opencode",
  "gemini",
  "zcode",
  "qwen",
  "grok",
  "kimi",
  "copilot",
]);

export const versionOf = exactVersion;

function tracker(host: HostKey, rule: VersionRule) {
  let version: string | undefined;
  let violation: RunReason | undefined;
  let sawOutput = false;
  let results = 0;
  return {
    host,
    setVersion(v: string | undefined) {
      if (v) version = v;
    },
    version: () => version,
    get measured() {
      return isMeasuredVersion(host, rule, version);
    },
    violation: () => violation,
    get sawOutput() {
      return sawOutput;
    },
    saw() {
      sawOutput = true;
    },
    result() {
      results++;
      if (results > 1) violation = "out_of_order";
    },
    after() {
      if (results > 0) violation = "out_of_order";
    },
    flag(v: RunReason) {
      violation ??= v;
    },
  };
}

const REPLY_TOOL = new RegExp(
  `(^|__|\\b)${MCP_SERVER_NAME}(__|_)?im_send_message$|^im_send_message$`,
);

export function claudeMapper(expectedSessionId?: string): HostMapper {
  let end: RunStatus | undefined;
  let inited = false;
  let hostText: string | undefined;
  let errorCode: string | undefined;
  let plan: PlanSignals = {};
  let hookBlocked = false;
  let retry: RunReason | undefined;
  let denied: string[] = [];
  const t = tracker("claude-code", "stream");
  return {
    name: "claude-stream-json",
    hasEvents: true,
    expectsOutput: true,
    host: t.host,
    version: t.version,
    get measured() {
      return t.measured;
    },
    violation: t.violation,
    get sawOutput() {
      return t.sawOutput;
    },
    line(text) {
      const ev = parseLine(text);
      if (!ev) return undefined;
      t.saw();
      if (ev.type === "result") {
        if (!inited) t.flag("out_of_order");
        t.result();
        if (typeof ev.result === "string" && (ev.is_error === true || hookBlocked))
          hostText = ev.result;
        end ??= hookBlocked ? failed("hook_blocked") : claudeResult(ev, errorCode, plan);
        if (denied.length === 0) denied = deniedTools(ev.permission_denials);
        return undefined;
      }
      t.after();
      plan = nextPlanSignals(plan, ev);
      if (ev.type === "system" && ev.subtype === "init") {
        if (inited) t.flag("out_of_order");
        inited = true;
        t.setVersion(versionOf(ev.claude_code_version));
        return !expectedSessionId || ev.session_id === expectedSessionId
          ? runStatus("working", "accepted")
          : runStatus("working");
      }
      if (ev.type === "system" && ev.subtype === "api_retry") {
        retry =
          ev.error_status === null || ev.error_status === undefined
            ? "no_network"
            : ev.error_status === 429 || ev.error_status === 529
              ? "rate_limited"
              : ev.error_status === 401
                ? "signed_out"
                : typeof ev.error_status === "number" && ev.error_status >= 500
                  ? "provider_down"
                  : undefined;
        return runStatus("working", "retrying");
      }
      if (
        ev.type === "system" &&
        ev.subtype === "informational" &&
        (ev.prompt_submit_outcome as { kind?: unknown } | undefined)?.kind === "blocked_by_hook"
      ) {
        hookBlocked = true;
        return runStatus("working");
      }
      if ((ev.type === "assistant" && typeof ev.error !== "string") || ev.type === "user") {
        retry = undefined;
        errorCode = undefined;
      }
      if (ev.type === "assistant") {
        if (typeof ev.error === "string") errorCode = ev.error;
        const content = (ev.message as { content?: unknown } | undefined)?.content;
        if (
          Array.isArray(content) &&
          content.some(
            (c) =>
              (c as { type?: string }).type === "tool_use" &&
              REPLY_TOOL.test(String((c as { name?: unknown }).name ?? "")),
          )
        )
          return runStatus("working", "replying");
      }
      return runStatus("working");
    },
    terminal: () => end,
    hostError: () => ownerLine(hostText),
    stalledReason: () => retry,
    denied: () => denied,
  };
}

export function deniedTools(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const names = new Set<string>();
  for (const d of v) {
    const n = (d as { tool_name?: unknown } | null)?.tool_name;
    if (typeof n === "string" && /^[A-Za-z0-9_.:-]{1,60}$/.test(n)) names.add(n);
    if (names.size >= 10) break;
  }
  return [...names];
}

export function claudeResult(
  ev: Record<string, unknown>,
  errorCode?: string,
  d1: { resetsAt?: unknown; apiError?: string | undefined } = {},
): RunStatus {
  if (ev.is_error === false) {
    if (ev.stop_reason === "refusal") return failed("model_refused");
    if (
      ev.num_turns === 0 &&
      typeof ev.result === "string" &&
      classifyHostText(ev.result) === "hook_blocked"
    )
      return failed("hook_blocked");
    if (ev.terminal_reason === undefined || ev.terminal_reason === "completed")
      return runStatus("done");
    return failed("host_error");
  }
  if (ev.is_error !== true) return unknownResult("unmeasured_host");
  const text = typeof ev.result === "string" ? ev.result : "";
  const status = typeof ev.api_error_status === "number" ? ev.api_error_status : undefined;
  const apiError = typeof ev.api_error === "string" ? ev.api_error : d1.apiError;
  const reason = classifyHostFailure({
    host: "claude-code",
    code: errorCode,
    status,
    text,
    apiError,
  });
  if (reason === "usage_exhausted") return failureFrom(planLimitReport(text, d1.resetsAt));
  if (reason !== "host_error") return failed(reason);
  if (ev.terminal_reason === "max_turns") return failed("timeout");
  if (ev.terminal_reason === "api_error" && status === 404) return failed("host_config");
  return failed("host_error");
}

export function codexMapper(): HostMapper {
  let end: RunStatus | undefined;
  let lastError: RunStatus | undefined;
  let hostText: string | undefined;
  let retry: RunReason | undefined;
  const t = tracker("codex", "json");
  return {
    name: "codex-exec-json",
    hasEvents: true,
    host: t.host,
    version: t.version,
    get measured() {
      return t.measured;
    },
    violation: t.violation,
    get sawOutput() {
      return t.sawOutput;
    },
    line(text) {
      const ev = parseLine(text);
      if (!ev) return undefined;
      t.saw();
      switch (ev.type) {
        case "thread.started":
          t.after();
          return runStatus("working", "accepted");
        case "turn.completed":
          t.result();
          end ??= runStatus("done");
          return undefined;
        case "error": {
          const e = ev.error as { message?: unknown; code?: unknown } | undefined;
          const msg =
            typeof ev.message === "string"
              ? ev.message
              : typeof e?.message === "string"
                ? e.message
                : "";
          lastError = failureFrom(
            classifyCodexError(typeof e?.code === "string" ? e.code : undefined, msg),
          );
          if (msg) hostText = msg;
          const cause = classifyHostText(msg);
          if (cause) retry = cause;
          return runStatus("working", "retrying");
        }
        case "turn.failed": {
          t.result();
          const e = ev.error as { message?: unknown; code?: unknown } | undefined;
          const msg =
            typeof ev.message === "string"
              ? ev.message
              : typeof e?.message === "string"
                ? e.message
                : "";
          if (msg) hostText = msg;
          end ??= failureFrom(
            classifyCodexError(typeof e?.code === "string" ? e.code : undefined, msg),
          );
          return undefined;
        }
        default: {
          t.after();
          const item = ev.item as { type?: unknown; tool?: unknown; name?: unknown } | undefined;
          if (
            typeof ev.type === "string" &&
            ev.type.startsWith("item.") &&
            item?.type !== "error"
          ) {
            retry = undefined;
            lastError = undefined;
          }
          if (
            typeof ev.type === "string" &&
            ev.type.startsWith("item.") &&
            item?.type === "mcp_tool_call" &&
            REPLY_TOOL.test(String(item.tool ?? item.name ?? ""))
          )
            return runStatus("working", "replying");
          return runStatus("working");
        }
      }
    },
    terminal: () => end ?? lastError,
    hostError: () => ownerLine(hostText),
    stalledReason: () => retry,
  };
}

export function agyMapper(version?: string): HostMapper {
  let end: RunStatus | undefined;
  let events = false;
  let inited = false;
  let hostText: string | undefined;
  const t = tracker("agy", "json");
  t.setVersion(version);
  const judge = (r: Record<string, unknown>): RunStatus => {
    if (r.status === "SUCCESS") return runStatus("done");
    const err = typeof r.error === "string" ? r.error : "";
    if (err) hostText = err;
    if (/invalid model selection|not recognized as a known model/i.test(err))
      return failed("model_unavailable");
    if (/authentication failed|authentication required/i.test(err)) return failed("signed_out");
    if (/plan model not specified/i.test(err)) return failed("host_error");
    return failureFrom(classifyErrorText(err));
  };
  return {
    name: "agy",
    expectsOutput: true,
    get hasEvents() {
      return events;
    },
    host: t.host,
    version: t.version,
    get measured() {
      return t.measured;
    },
    violation: t.violation,
    get sawOutput() {
      return t.sawOutput;
    },
    line(text) {
      const ev = parseLine(text);
      if (!ev) return undefined;
      t.saw();
      if (typeof ev.event === "string") {
        events = true;
        if (ev.event === "result") {
          const r = (ev.result ?? {}) as Record<string, unknown>;
          if (!inited && r.status === "SUCCESS") t.flag("out_of_order");
          t.result();
          end ??= judge(r);
          return undefined;
        }
        t.after();
        if (ev.event === "init") {
          inited = true;
          return runStatus("working", "accepted");
        }
        return runStatus("working");
      }
      if (typeof ev.status === "string") {
        t.result();
        end ??= judge(ev);
      }
      return undefined;
    },
    terminal: () => end,
    hostError: () => ownerLine(hostText),
  };
}

export function acpMapper(): HostMapper & {
  update(kind: string | undefined, toolName?: string): RunStatus;
  permission(): RunStatus;
  stop(reason: string | undefined, error?: string): void;
} {
  let end: RunStatus | undefined;
  let hostText: string | undefined;
  const t = tracker("acp", "json");
  return {
    name: "acp",
    hasEvents: true,
    host: t.host,
    version: t.version,
    get measured() {
      return t.measured;
    },
    violation: t.violation,
    get sawOutput() {
      return t.sawOutput;
    },
    line: () => undefined,
    update(kind, toolName) {
      t.saw();
      t.after();
      if (
        (kind === "tool_call" || kind === "tool_call_update") &&
        toolName &&
        REPLY_TOOL.test(toolName)
      )
        return runStatus("working", "replying");
      return runStatus("working");
    },
    permission: () => runStatus("waiting_for_owner", "session_permission"),
    stop(reason, error) {
      t.saw();
      t.result();
      if (end) return;
      if (error !== undefined) {
        hostText = error;
        end = failureFrom(classifyErrorText(error));
        return;
      }
      if (reason === undefined || reason === "end_turn") end = runStatus("done");
      else if (reason === "max_tokens" || reason === "max_turn_requests") end = failed("timeout");
      else if (reason === "cancelled") end = runStatus("failed", "cancelled");
      else if (reason === "refusal") end = failed("model_refused");
      else end = failed("host_error");
    },
    terminal: () => end,
    hostError: () => ownerLine(hostText),
  };
}

export function specMapper(
  format: string,
  o: { hasStatusRule?: boolean } = {},
): HostMapper & { setEnd(s: RunStatus | undefined): void; readonly hasStatusRule: boolean } {
  let end: RunStatus | undefined;
  const structured = format === "json" || format === "jsonl";
  const t = tracker("spec", "json");
  return {
    name: `spec-${format}`,
    hasEvents: structured,
    hasStatusRule: o.hasStatusRule ?? false,
    host: t.host,
    version: t.version,
    get measured() {
      return t.measured;
    },
    violation: t.violation,
    get sawOutput() {
      return t.sawOutput;
    },
    line(text) {
      if (!structured || !parseLine(text)) return undefined;
      t.saw();
      return runStatus("working");
    },
    terminal: () => end,
    setEnd(s) {
      end = s;
    },
  };
}

export function specTerminal(
  rules: {
    format: string;
    status?: { extract: Extract; ok: Array<string | number | boolean> } | undefined;
  },
  cap: { stdout: string; stderr: string },
  parsed: { failed: boolean; error?: string | undefined },
): RunStatus | undefined {
  if (rules.format !== "json" && rules.format !== "jsonl") return undefined;
  const docs = [
    ...cap.stdout.split("\n").map((l) => parseLine(l)),
    parseLine(cap.stdout.replace(/\n/g, " ")),
  ].filter((d): d is Record<string, unknown> => d !== undefined);
  if (docs.some((d) => d.is_error === true))
    return failureFrom(classifyErrorText(parsed.error ?? ""));
  if (rules.status) {
    const v = extractValue(rules.status.extract, cap);
    if (v === undefined) return undefined;
    return rules.status.ok.includes(v)
      ? runStatus("done")
      : failureFrom(classifyErrorText(parsed.error ?? ""));
  }
  if (parsed.failed) return failureFrom(classifyErrorText(parsed.error ?? ""));
  return undefined;
}

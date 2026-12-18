// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { WakeDoneOutcome } from "../../core/wakes.js";
import { failed, runStatus, unknownResult, type RunReason, type RunStatus } from "../lifecycle.js";
import type { HostMapper } from "./types.js";
import { classifyHostFailure } from "../host-failure.js";

export interface RunEnd {
  mapper: HostMapper;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  signal?: string | null;
  stderr?: string;
  replyFailed?: boolean;
  recorded?: WakeDoneOutcome;
  treeAlive?: boolean;
  abandoned?: boolean;
  stoppedFor?: RunReason;
  confined?: boolean;
  keyLogin?: boolean;
}

export interface RunVerdict {
  status: RunStatus;
  outcome?: WakeDoneOutcome;
  error?: string;
  fromHost: boolean;
  cutShort?: RunStatus;
}

export function appMissing(spawnError: string): boolean {
  const m = /^spawn (\S+) ENOENT\b/.exec(spawnError.trim());
  if (!m) return false;
  const prog = m[1]!.split("/").pop()!;
  return prog !== "bwrap" && prog !== "sandbox-exec";
}

function cutShortOf(e: RunEnd): RunStatus | undefined {
  if (e.recorded !== "replied" || e.cancelled || e.spawnError !== undefined) return undefined;
  const rest: RunEnd = { ...e };
  delete rest.recorded;
  const t = finalStatus0(rest);
  if (t.status.kind !== "failed") return undefined;
  const r = t.status.reason;
  if (r === "still_running" || r === "not_stopped" || r === "cancelled") return undefined;
  if (e.mapper.terminal()?.kind === "done") return undefined;
  return t.status;
}

export function finalStatus(e: RunEnd): RunVerdict {
  const v = finalStatus0(e);
  const cut = cutShortOf(e);
  if (cut) v.cutShort = cut;
  if (v.status.kind === "failed" && v.status.reason === "signed_out" && e.confined && e.keyLogin) {
    const s = failed("key_login");
    return { ...v, status: s, ...(v.outcome === "error" ? { error: s.detail } : {}) };
  }
  return v;
}

function finalStatus0(e: RunEnd): RunVerdict {
  const ok = (status: RunStatus, outcome: WakeDoneOutcome): RunVerdict => ({
    status,
    outcome,
    fromHost: true,
  });
  const err = (s: RunStatus): RunVerdict => ({
    status: s,
    outcome: "error",
    error: s.detail,
    fromHost: false,
  });
  const quiet = (reason: RunReason): RunVerdict => ({
    status: unknownResult(reason),
    outcome: "no_reply",
    fromHost: false,
  });
  if (e.cancelled) return { status: runStatus("failed", "cancelled"), fromHost: false };
  if (e.recorded === "replied") return ok(runStatus("done", "replied"), "replied");
  if (e.abandoned) return err(failed("not_stopped"));
  if (e.timedOut) return err(failed(e.mapper.stalledReason?.() ?? "timeout"));
  if (e.stoppedFor) return err(failed(e.stoppedFor));
  if (e.spawnError !== undefined) {
    if (appMissing(e.spawnError)) return err(failed("host_missing"));
    const code = /\b(E[A-Z]{2,})\b/.exec(e.spawnError)?.[1];
    return err(failed(code === "ENOSPC" ? "disk_full" : "host_did_not_start"));
  }
  const m = e.mapper;
  const violation = m.violation();
  if (violation) return quiet(violation);
  const host = m.terminal();
  if (host?.kind === "failed") {
    if (e.recorded === "no_reply") return ok(runStatus("done", "no_reply"), "no_reply");
    return err(host);
  }
  if (e.replyFailed && e.recorded === undefined && e.exitCode === 0 && !e.treeAlive)
    return err(failed("post_failed"));
  if (host?.kind === "unknown")
    return e.recorded === "no_reply"
      ? ok(runStatus("done", "no_reply"), "no_reply")
      : quiet(host.reason ?? "unmeasured_host");
  if (host?.kind === "done") {
    if (e.exitCode !== 0) return err(failed("host_error"));
    if (e.treeAlive) return err(failed("still_running"));
    if (e.recorded === "no_reply") return ok(runStatus("done", "no_reply"), "no_reply");
    if ((m.denied?.().length ?? 0) > 0) return err(failed("blocked_by_permissions"));
    if (!m.measured) return quiet("unmeasured_host");
    return ok(runStatus("done"), "no_reply");
  }
  if (e.recorded === "no_reply" && e.exitCode === 0)
    return ok(runStatus("done", "no_reply"), "no_reply");
  if (e.treeAlive) return err(failed("still_running"));
  if (e.exitCode !== 0) {
    if (e.signal) return err(failed("host_stopped"));
    const said = classifyHostFailure({ host: "other", text: e.stderr ?? "" });
    return err(failed(said));
  }
  if (m.expectsOutput && !m.sawOutput) return err(failed("empty_result"));
  const noRule = "hasStatusRule" in m && (m as { hasStatusRule: boolean }).hasStatusRule === false;
  return quiet(noRule ? "no_status_rule" : "unmeasured_host");
}

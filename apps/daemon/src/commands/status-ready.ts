// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { ConfigStore } from "../core/config.js";
import { observeLock } from "../core/lock.js";
import { checkStartGate, type GateRole } from "../core/migrate/gate.js";
import { connectRunner } from "../core/runner-sock.js";
import type { RunnerStatus } from "../core/supervisor.js";
import {
  INCONCLUSIVE,
  NO_REPLY,
  readinessDecision,
  readinessReport,
  readinessVersion,
  type ReadinessObservation,
  type ReadyCode,
} from "./install-readiness.js";

export type GuardObservation = Extract<ReadinessObservation, { code: 7 }>;

export function readinessGuard(
  home: string,
  role: GateRole = "readonly",
): GuardObservation | undefined {
  const gate = checkStartGate({ home, role, lookOnly: true });
  return gate.ok ? undefined : { code: 7, reason: gate.refusal.reason, refusal: gate.refusal };
}

export function localPairingReport(home: string): "empty" | "configured" | "unknown" {
  try {
    if (!readinessGuard(home, "normal"))
      return new ConfigStore(home).load().agents.length === 0 ? "empty" : "configured";
  } catch {
  }
  return "unknown";
}

export async function observeReadiness(o: {
  home: string;
  expect?: string;
  timeoutMs?: number;
}): Promise<ReadinessObservation> {
  const end = performance.now() + (o.timeoutMs ?? 1500);
  const guard = readinessGuard(o.home);
  if (guard) return guard;
  const left = end - performance.now();
  if (left <= 0) return INCONCLUSIVE;
  const c = await connectRunner(o.home, { timeoutMs: Math.ceil(left) });
  if (c.ok) {
    try {
      const left = end - performance.now();
      const { version } = c.client;
      if (left <= 0 || !readinessVersion(version)) return INCONCLUSIVE;
      if (o.expect !== undefined && version !== o.expect)
        return { code: 2, reason: "other_version", version };
      const status = await c.client.request<Pick<RunnerStatus, "stopping">>(
        "status",
        undefined,
        Math.ceil(left),
      );
      if (performance.now() >= end) return INCONCLUSIVE;
      if (status?.stopping === "stop" || status?.stopping === "restart")
        return { code: 4, reason: "draining" };
      return status?.stopping === false
        ? { code: 0, reason: "ready", version }
        : { code: 4, reason: "unverified" };
    } catch {
      return INCONCLUSIVE;
    } finally {
      c.client.close();
    }
  }
  if (c.why !== "none") return { code: 4, reason: c.why };
  const lock = observeLock(path.join(o.home, "runner.lock"));
  if (lock === "unknown") return INCONCLUSIVE;
  return lock === "held" ? { code: 4, reason: "holder" } : NO_REPLY;
}

export async function readyCommand(o: {
  home: string;
  expect?: string;
  out?: (l: string) => void;
  error?: (l: string) => void;
  timeoutMs?: number;
  report?: boolean;
}): Promise<ReadyCode> {
  const out = o.out ?? ((l: string) => process.stdout.write(l + "\n"));
  const err = o.error ?? ((l: string) => process.stderr.write(l + "\n"));
  const result = await observeReadiness(o);
  if (o.report) {
    out(readinessReport(result));
    if (result.code === 7) err(result.refusal.message);
  } else {
    (result.code === 7 ? err : out)(
      readinessDecision(result, "check", o.expect ? { expected: o.expect } : {}).sentence,
    );
  }
  return result.code;
}

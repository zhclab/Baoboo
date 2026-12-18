// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { registryNonConformance } from "./conformance.js";
import { versionVerdict, type HostRules } from "./host-rules.js";
import type { TranscriptRecord } from "./transcript.js";
import { turnFormatHold } from "./turns.js";

export interface FormatHold {
  why: "unchecked_version" | "nonconforming";
  version?: string;
  detail: string;
}

export interface FormatGateInput {
  registry?: ReadonlyArray<Record<string, unknown>>;
  recordedVersion?: string;
  records?: readonly TranscriptRecord[];
  rules: HostRules;
}

export function formatGate(i: FormatGateInput): FormatHold | null {
  for (const raw of i.registry ?? []) {
    const version = typeof raw.version === "string" ? raw.version.slice(0, 32) : undefined;
    const bad = registryNonConformance(raw);
    if (bad) return { why: "nonconforming", ...(version ? { version } : {}), detail: bad };
    if (versionVerdict(i.rules, "registry", raw.version) === "unchecked")
      return {
        why: "unchecked_version",
        ...(version ? { version } : {}),
        detail: `registry version ${version ?? "(none)"} not in the measured table`,
      };
  }
  if (i.recordedVersion !== undefined && !(i.registry && i.registry.length > 0)) {
    if (versionVerdict(i.rules, "registry", i.recordedVersion) === "unchecked")
      return {
        why: "unchecked_version",
        version: i.recordedVersion.slice(0, 32),
        detail: `recorded version ${i.recordedVersion.slice(0, 32)} not in the measured table`,
      };
  }
  return i.records ? turnFormatHold(i.records, i.rules) : null;
}

export function recordsFromNonce(
  records: readonly TranscriptRecord[],
  nonce: string,
): TranscriptRecord[] {
  if (!nonce) return [...records];
  const at = records.findIndex((r) => JSON.stringify(r).includes(nonce));
  return at < 0 ? [...records] : records.slice(at);
}

export class FormatHeldError extends Error {
  constructor(readonly formatHold: FormatHold) {
    super(`held: the session is not in a format Baoboo has measured (${formatHold.detail})`);
    this.name = "FormatHeldError";
  }
}

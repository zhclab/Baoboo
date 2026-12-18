// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { RunReason, RunStatus } from "../lifecycle.js";

export interface HostMapper {
  readonly name: string;
  readonly hasEvents: boolean;
  readonly host: string;
  version(): string | undefined;
  readonly measured: boolean;
  violation(): RunReason | undefined;
  readonly sawOutput: boolean;
  readonly expectsOutput?: boolean;
  line(text: string): RunStatus | undefined;
  terminal(): RunStatus | undefined;
  hostError?(): string | undefined;
  denied?(): string[];
  stalledReason?(): RunReason | undefined;
}

export function parseLine(text: string): Record<string, unknown> | undefined {
  const t = text.trim();
  if (!t.startsWith("{")) return undefined;
  try {
    const j: unknown = JSON.parse(t);
    return j && typeof j === "object" && !Array.isArray(j)
      ? (j as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function feedAll(m: HostMapper, out: string): RunStatus[] {
  const seen: RunStatus[] = [];
  for (const l of out.split("\n")) {
    const s = m.line(l);
    if (s) seen.push(s);
  }
  return seen;
}

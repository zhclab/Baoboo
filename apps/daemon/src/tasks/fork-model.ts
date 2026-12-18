// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { TranscriptRecord } from "../session-bind/transcript.js";

const MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]{0,63}$/;

export function forkModel(records: readonly TranscriptRecord[] | null): string | undefined {
  if (!records) return undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!;
    if (r.type !== "assistant" || r.isSidechain === true) continue;
    const m = (r.message as { model?: unknown } | undefined)?.model;
    if (typeof m === "string" && MODEL_ID.test(m)) return m;
  }
  return undefined;
}

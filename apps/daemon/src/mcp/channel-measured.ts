// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const CHANNEL_CASES = ["idle", "mid_turn", "permission_prompt", "just_compacted"] as const;
export type ChannelCase = (typeof CHANNEL_CASES)[number];

export interface ChannelCaseResult {
  started: boolean;
  enqueued_ms: number | null;
  started_ms: number | null;
  note: string;
}

export interface ChannelMeasurement {
  version: string;
  cases: Partial<Record<ChannelCase, ChannelCaseResult>>;
}

export const CHANNEL_MEASUREMENTS: readonly ChannelMeasurement[] = [
  {
    version: "2.1.325",
    cases: {
      idle: {
        started: true,
        enqueued_ms: 246,
        started_ms: 246,
        note: "at the prompt: enqueue, dequeue and the channel user record within one poll; answered with the reply tool",
      },
      mid_turn: {
        started: true,
        enqueued_ms: 123,
        started_ms: 6491,
        note: "during an owner turn (a long answer): only enqueued until that turn ended, then its own turn started",
      },
      permission_prompt: {
        started: true,
        enqueued_ms: 121,
        started_ms: 25400,
        note: "while the session waited on a Bash permission prompt: only enqueued for 25 s (not taken); once the prompt was answered it was removed from the queue (absorbed_mid_turn) and given to the running turn as a queued_command attachment from the channel",
      },
      just_compacted: {
        started: true,
        enqueued_ms: 610,
        started_ms: 610,
        note: "right after /compact finished: its turn started at once; the compaction summary quotes earlier tags but has no channel origin",
      },
    },
  },
];

export const CHANNEL_ADMITTED_CLAUDE_VERSIONS: readonly string[] = CHANNEL_MEASUREMENTS.filter(
  (m) => CHANNEL_CASES.every((c) => m.cases[c]?.started === true),
).map((m) => m.version);

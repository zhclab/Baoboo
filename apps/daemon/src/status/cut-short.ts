// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { failed, type RunStatus } from "./lifecycle.js";

const WHY: Record<string, string> = {
  usage_exhausted: "hit its usage limit",
  rate_limited: "hit a limit",
  timeout: "ran out of time",
  stalled: "stopped responding",
  signed_out: "lost its sign-in",
  no_network: "lost its connection",
  provider_down: "lost its AI service",
  disk_full: "ran out of disk space",
  host_stopped: "was stopped",
  model_unavailable: "could not use its model",
  model_refused: "declined to go on",
};

const NEXT: Record<string, string> = {
  usage_exhausted: "ask again after its limit resets",
  rate_limited: "ask again in a little while",
  signed_out: "its owner must sign in again",
  disk_full: "its owner must free up disk space",
  no_network: "ask again when its computer is online",
};

export function cutShortSentence(why: RunStatus): string {
  const w = (why.reason && WHY[why.reason]) || "stopped with an error";
  const next = (why.reason && NEXT[why.reason]) || "ask again for the rest";
  return `It sent a reply, then ${w}. It may be unfinished: ${next}.`;
}

export const cutShortStatus = (why: RunStatus): RunStatus =>
  failed("reply_cut_short", cutShortSentence(why));

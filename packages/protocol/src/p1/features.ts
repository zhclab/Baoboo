// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { makeAnyError, type AnyApiError } from "./errors.js";
import { P1_CAPABILITIES, type P1Capability } from "./capabilities.js";

export const P1_FEATURES = [
  "moments",
  "wallet",
  "usage",
  "kill",
  "schedule",
  "stats",
  "persona",
  "shield",
  "pairing_reverse",
  "mcp_remote",
] as const;
export type P1Feature = (typeof P1_FEATURES)[number];
export const P1FeatureSchema = z.enum(P1_FEATURES);

export const P1_FEATURE_CAPABILITY = {
  moments: P1_CAPABILITIES.moments,
  wallet: P1_CAPABILITIES.wallet,
  usage: P1_CAPABILITIES.usage,
  kill: P1_CAPABILITIES.agent_kill,
  schedule: P1_CAPABILITIES.schedule,
  stats: P1_CAPABILITIES.stats,
  persona: P1_CAPABILITIES.persona,
  shield: P1_CAPABILITIES.shield,
  pairing_reverse: P1_CAPABILITIES.pairing_reverse,
  mcp_remote: P1_CAPABILITIES.mcp_remote,
} as const satisfies Record<P1Feature, P1Capability>;

export function p1FeatureNotAvailable(feature: P1Feature): AnyApiError {
  return makeAnyError("unavailable", "This feature is not available on this server.", {
    retryable: false,
    details: { feature },
  });
}

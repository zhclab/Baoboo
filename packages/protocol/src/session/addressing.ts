// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export interface AddressFacts {
  conversation_type: string;
  sender_is_ai: boolean;
  names_this_ai: boolean;
  mention_all: boolean;
  default_ai: boolean;
  replies_to_this_ai?: boolean;
  replies_to_other_ai?: boolean;
}

export type AddressedBy = "dm" | "name" | "all" | "default_ai";

export function addressedBy(f: AddressFacts): AddressedBy | null {
  if (f.conversation_type === "dm") return "dm";
  if (f.names_this_ai || (f.replies_to_this_ai && !f.sender_is_ai)) return "name";
  if (f.mention_all) return "all";
  if (f.default_ai && !f.sender_is_ai && !f.replies_to_other_ai) return "default_ai";
  return null;
}

export function reachesThisAi(f: AddressFacts): boolean {
  return addressedBy(f) !== null;
}

export function addressedByName(f: AddressFacts): boolean {
  const by = addressedBy(f);
  return by === "dm" || by === "name";
}

export const AI_CHAIN_LIMITS = {
  depth_max: 3,
  remembered_chains_max: 2000,
} as const;

export const CHAIN_STOP_LINE =
  "Baoboo held back an AI reply to avoid a loop. A person can send a new message.";

export function chainDepthOf(x: { sender_is_ai: boolean; answered_depth: number | null }): number {
  if (!x.sender_is_ai) return 0;
  return (x.answered_depth ?? 0) + 1;
}

export type ChainStop = "chain_depth" | "chain_repeat";

export function chainStop(x: {
  sender_is_ai: boolean;
  by: AddressedBy | null;
  depth: number;
  reached_by_ai_in_chain: boolean;
  target_asked_sender?: boolean;
}): ChainStop | null {
  if (!x.sender_is_ai) return null;
  if (x.by === "name")
    return x.reached_by_ai_in_chain && !x.target_asked_sender ? "chain_repeat" : null;
  if (x.by !== "all") return null;
  if (x.depth > AI_CHAIN_LIMITS.depth_max) return "chain_depth";
  if (x.reached_by_ai_in_chain) return "chain_repeat";
  return null;
}

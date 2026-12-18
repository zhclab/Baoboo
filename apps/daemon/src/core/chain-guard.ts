// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  AI_CHAIN_LIMITS,
  addressedBy,
  chainStop,
  type ChainStop,
  type Message,
  type Wake,
} from "@baoboo/protocol";

const reachedHere = new Map<string, string>();

const keyOf = (aiId: string, root: string) => `${aiId.toLowerCase()}:${root.toLowerCase()}`;

export function chainStopHere(x: {
  aiId: string;
  wake: Pick<Wake, "reason" | "hop_count" | "chain_depth" | "chain_root_id">;
  trigger: Pick<Message, "id" | "sender" | "mentions" | "mention_all">;
  conversationType: string | undefined;
}): ChainStop | null {
  const senderIsAi = x.trigger.sender.type !== "human";
  const by = addressedBy({
    conversation_type: x.conversationType === "dm" ? "dm" : "group",
    sender_is_ai: senderIsAi,
    names_this_ai: (x.trigger.mentions ?? []).some((m) => m.toLowerCase() === x.aiId.toLowerCase()),
    mention_all: x.trigger.mention_all === true,
    default_ai: x.wake.reason === "default_responder",
  });
  if (by === "name") return null;
  const root = x.wake.chain_root_id ?? null;
  const before = root ? reachedHere.get(keyOf(x.aiId, root)) : undefined;
  const stop = chainStop({
    sender_is_ai: senderIsAi,
    by,
    depth: x.wake.chain_depth ?? x.wake.hop_count,
    reached_by_ai_in_chain: before !== undefined && before !== x.trigger.id,
  });
  if (!stop && senderIsAi && root && before === undefined) {
    reachedHere.set(keyOf(x.aiId, root), x.trigger.id);
    while (reachedHere.size > AI_CHAIN_LIMITS.remembered_chains_max) {
      const oldest = reachedHere.keys().next().value;
      if (oldest === undefined) break;
      reachedHere.delete(oldest);
    }
  }
  return stop;
}

export function forgetChainsForTests(): void {
  reachedHere.clear();
}

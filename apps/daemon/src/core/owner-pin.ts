// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CONNECT_SAME_AI } from "./reconnect.js";
import type { AgentConfig } from "./config.js";
import type { Logger } from "./logger.js";
import type { Store } from "./store.js";

export const OWNER_PIN_KEY = "bind.owner_id";
export const OWNER_CONFLICT_KEY = "bind.owner_conflict";

export type OwnerPinState = "paired" | "kept_from_before" | "none" | "conflict";

export const OWNER_CONFLICT_NOTICE =
  "The owner recorded when this AI was paired on this computer does not match the one stored for it, so nobody is treated as its owner. To fix it, take this AI off this computer with `baoboo ai remove <Baoboo ID>`, then " +
  CONNECT_SAME_AI;
export const OWNER_UNKNOWN_NOTICE =
  "This AI was paired before Baoboo recorded its owner on this computer, so nobody is treated as its owner here. To fix it, take this AI off this computer with `baoboo ai remove <Baoboo ID>`, then " +
  CONNECT_SAME_AI;

export function reconcileOwnerPin(
  store: Store,
  agent: Pick<AgentConfig, "owner">,
  log?: Logger,
): OwnerPinState {
  const pin = store.getKv(OWNER_PIN_KEY)?.toLowerCase() || undefined;
  const paired = agent.owner?.actor_id.toLowerCase();
  if (paired) {
    if (!pin) {
      store.setKv(OWNER_PIN_KEY, paired);
      return "paired";
    }
    if (pin === paired) {
      store.setKv(OWNER_CONFLICT_KEY, "");
      return "paired";
    }
    store.setKv(OWNER_PIN_KEY, "");
    store.setKv(OWNER_CONFLICT_KEY, "1");
    log?.warn("owner pin does not match the pairing record; nobody is the owner", {});
    return "conflict";
  }
  return pin ? "kept_from_before" : "none";
}

export function ownerStateNotice(store: Store): string | undefined {
  if (pinnedOwner(store)) return undefined;
  return store.getKv(OWNER_CONFLICT_KEY) === "1" ? OWNER_CONFLICT_NOTICE : OWNER_UNKNOWN_NOTICE;
}

export function pinnedOwner(store: Store): string | undefined {
  return store.getKv(OWNER_PIN_KEY)?.toLowerCase() || undefined;
}

export function ownerCardHints(
  ownerId: string | undefined,
  paired: AgentConfig["owner"] | undefined,
  server: { id?: string; handle?: string; display_name?: string } | undefined,
): { owner_name?: string; owner_baoboo_id?: string } {
  const id = ownerId?.toLowerCase();
  if (!id) return {};
  if (paired && paired.actor_id.toLowerCase() === id && paired.baoboo_id && paired.name)
    return { owner_name: paired.name, owner_baoboo_id: paired.baoboo_id };
  if (server?.id?.toLowerCase() === id && server.handle && server.display_name)
    return { owner_name: server.display_name, owner_baoboo_id: server.handle };
  return {};
}

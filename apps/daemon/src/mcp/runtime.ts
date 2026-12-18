// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { GrantStore } from "../session-bind/grants-store.js";
import type { ApiClient } from "../api/client.js";
import type { Store } from "../core/store.js";
import type { WakeTracker } from "../core/wakes.js";
import type { Logger } from "../core/logger.js";
import type { AreaPins, PinnedRoot, RootSpec } from "../core/path-identity.js";

export class SeenCollector {
  private readonly seqs = new Map<string, Set<number>>();
  note(conversationId: string, seq: number): void {
    let s = this.seqs.get(conversationId);
    if (!s) this.seqs.set(conversationId, (s = new Set()));
    s.add(seq);
  }
  all(conversationId: string): number[] {
    return [...(this.seqs.get(conversationId) ?? [])].sort((a, b) => a - b);
  }
  contiguousFrom(conversationId: string, base: number): number {
    const s = this.seqs.get(conversationId);
    let hwm = base;
    while (s?.has(hwm + 1)) hwm++;
    return hwm;
  }
}

export interface AgentRuntime {
  api: ApiClient;
  store: Store;
  tracker: WakeTracker;
  log: Logger;
  actorId: string;
  handle: string;
  fileRoots: readonly RootSpec[];
  areaPins?: AreaPins;
  alsoAreaPins?: AreaPins;
  requireInside?: readonly PinnedRoot[];
  askHold?: (workdir: string) => { code: string } | undefined;
  workspacesDir: string;
  soleAi?: boolean;
  serverHas?: (capability: string) => boolean;
  rehello?: () => void;
  grantStore?: GrantStore;
  othersMeasured?: import("../core/peer-admission.js").OthersMeasured;
  askOpenHere?: () => Promise<boolean>;
  readinessAdmitsHere?: (version: string) => boolean;
  allowedList?: import("../core/peer-admission.js").AllowedList;
  seen?: SeenCollector;
  noticeScope?: string | null;
  runWakeId?: string;
  sendOnlyTo?: string;
  ownerWakeChat?: string;
  readClosed?: readonly string[];
  readClosedWhole?: { closed: readonly string[]; open: readonly string[] };
}

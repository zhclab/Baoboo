// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Store } from "../core/store.js";

const KEY = "queue.clear_requested_at";

export function requestQueueClear(store: Store, now = Date.now()): void {
  store.setKv(KEY, String(now));
}

export function queueClearedAt(store: Store): number | undefined {
  const at = Number(store.getKv(KEY) || NaN);
  return Number.isFinite(at) ? at : undefined;
}

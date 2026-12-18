// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { Store } from "./store.js";

export const PAIRED_AI_NAME_KEY = "pairing.ai_name";
const MAX = 200;

export function pairedAiName(store: Pick<Store, "getKv">): string | undefined {
  const v = store.getKv(PAIRED_AI_NAME_KEY)?.trim();
  return v && v.length <= MAX ? v : undefined;
}

export function pinPairedAiName(agentDir: string, name: string | undefined): void {
  const n = name?.trim();
  if (!n || n.length > MAX) return;
  const store = new Store(path.join(agentDir, "store.db"));
  try {
    store.setKv(PAIRED_AI_NAME_KEY, n);
  } finally {
    store.close();
  }
}

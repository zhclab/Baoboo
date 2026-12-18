// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const OWNER_STOP_SIGNALS = ["SIGINT", "SIGHUP"] as const;

export function onSignals(signals: readonly NodeJS.Signals[], fn: () => void): () => void {
  for (const s of signals) process.on(s, fn);
  return () => {
    for (const s of signals) process.off(s, fn);
  };
}

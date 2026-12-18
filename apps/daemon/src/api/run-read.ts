// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { RUN_WAKE_HEADER } from "@baoboo/protocol";

export function namedRun(wakeId: string | undefined): { headers?: Record<string, string> } {
  return wakeId ? { headers: { [RUN_WAKE_HEADER]: wakeId } } : {};
}

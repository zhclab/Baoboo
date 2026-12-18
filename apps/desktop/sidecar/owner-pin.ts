// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { kvOf, withStoreRead } from "../../daemon/src/core/migrate/steps/common.js";
import { OWNER_PIN_KEY } from "../../daemon/src/core/owner-pin.js";

export function readOwnerPin(agentDir: string): string | undefined {
  return (
    withStoreRead(path.join(agentDir, "store.db"), (db) =>
      kvOf(db, OWNER_PIN_KEY),
    )?.toLowerCase() || undefined
  );
}

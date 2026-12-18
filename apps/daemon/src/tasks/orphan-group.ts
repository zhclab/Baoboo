// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import os from "node:os";
import { groupMembers } from "../headless/proc.js";
import { processInfo } from "../core/proc.js";

const TOLERANCE_MS = 2_000;

export interface OrphanCheck {
  pid: number;
  procStart: number | null;
  maxRunMs?: number;
  members?: (pgid: number) => string[] | null;
  startOf?: (pid: number) => number | undefined;
  now?: number;
  bootEpochMs?: number;
  selfStartMs?: number;
}

export function orphanGroupIsOurs(c: OrphanCheck): boolean {
  if (!Number.isSafeInteger(c.pid) || c.pid <= 1 || c.procStart === null) return false;
  const now = c.now ?? Date.now();
  const boot = c.bootEpochMs ?? now - os.uptime() * 1000;
  const self = c.selfStartMs ?? now - process.uptime() * 1000;
  if (c.procStart < boot - TOLERANCE_MS) return false;
  const list = (c.members ?? groupMembers)(c.pid);
  if (list === null) return false;
  const living = list.filter((m) => !/^\d+ Z/.test(m)).map((m) => Number(m.split(" ")[0]));
  if (living.length === 0) return false;
  if (living.includes(c.pid)) return false;
  const startOf = c.startOf ?? ((p: number) => processInfo(p).startEpochMs);
  return living.every((p) => {
    const s = startOf(p);
    return (
      s !== undefined &&
      s >= c.procStart! - TOLERANCE_MS &&
      s <= self + TOLERANCE_MS &&
      (c.maxRunMs === undefined || s <= c.procStart! + c.maxRunMs + TOLERANCE_MS)
    );
  });
}

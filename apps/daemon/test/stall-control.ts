// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { monitorEventLoopDelay } from "node:perf_hooks";
import { expect } from "vitest";

export const HOLD_MS = 2000;
export const STALL_MARGIN_MS = 600;

export async function stallOver<T>(
  f: () => Promise<T>,
  windowMs: number,
): Promise<{ r: T; maxMs: number }> {
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  await new Promise((res) => setTimeout(res, 50));
  try {
    const t = Date.now();
    const r = await f();
    const left = windowMs - (Date.now() - t);
    if (left > 0) await new Promise((res) => setTimeout(res, left));
    await new Promise((res) => setTimeout(res, 50));
    return { r, maxMs: h.max / 1e6 };
  } finally {
    h.disable();
  }
}

export function expectNoLockStall(
  name: string,
  heldMs: number,
  controlMs: number,
  holdMs = HOLD_MS,
): void {
  process.stdout.write(
    `lock wait ${name}: longest stall ${heldMs.toFixed(1)} ms held, ${controlMs.toFixed(1)} ms control (hold ${holdMs} ms)\n`,
  );
  expect(heldMs).toBeLessThanOrEqual(controlMs + STALL_MARGIN_MS);
  expect(heldMs).toBeLessThan(holdMs - STALL_MARGIN_MS);
}

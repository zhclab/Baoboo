// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const MAX_STEP_MS = 30_000;

export class AwakeStopwatch {
  private last: number;
  private total = 0;
  slept = false;

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly maxStepMs = MAX_STEP_MS,
  ) {
    this.last = now();
  }

  elapsed(): number {
    const t = this.now();
    const step = t - this.last;
    this.last = t;
    if (step > this.maxStepMs) this.slept = true;
    this.total += Math.max(0, Math.min(step, this.maxStepMs));
    return this.total;
  }
}

export function stopwatchForPoll(
  pollMs: number,
  now: () => number = () => Date.now(),
): AwakeStopwatch {
  return new AwakeStopwatch(now, Math.min(MAX_STEP_MS, Math.max(pollMs * 20, 1000)));
}

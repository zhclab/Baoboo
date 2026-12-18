// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export class RunMeter {
  start(): void {}
  tick(): void {}
  finish(...ignored: unknown[]): void {
    void ignored;
  }
}
export class UsageReporter {
  readonly sliceMs = 60_000;
  constructor(...ignored: unknown[]) {
    void ignored;
  }
  start(): void {}
  stop(): void {}
  enqueue(...ignored: unknown[]): void {
    void ignored;
  }
  meter(...ignored: unknown[]): RunMeter {
    void ignored;
    return new RunMeter();
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
}

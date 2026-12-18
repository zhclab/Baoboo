// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const COARSE_SLACK_MS = 2_000;

export class ServerClock {
  private offset = 0;
  private known = false;

  constructor(private readonly local: () => number = () => Date.now()) {}

  get offsetMs(): number {
    return this.offset;
  }

  now(): number {
    return this.local() + this.offset;
  }

  note(serverMs: number, localMs = this.local(), coarse = false): void {
    if (!Number.isFinite(serverMs)) return;
    const next = serverMs - localMs;
    if (coarse && this.known && Math.abs(next - this.offset) <= COARSE_SLACK_MS) return;
    this.offset = next;
    this.known = true;
  }

  noteIso(iso: string | null | undefined, localMs = this.local(), coarse = false): void {
    if (iso) this.note(Date.parse(iso), localMs, coarse);
  }
}

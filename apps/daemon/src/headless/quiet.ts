// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const QUIET_NOTICE_MS = 3 * 60_000;
export const QUIET_STOP_MS = 10 * 60_000;

export interface QuietWatchOptions {
  noticeMs?: number;
  stopMs?: number;
  checkMs?: number;
  now?: () => number;
}

export class QuietWatch {
  private readonly noticeMs: number;
  private readonly stopMs: number;
  private readonly checkMs: number;
  private readonly now: () => number;
  private last: number;
  private holds = 0;
  private noticed = false;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private onNotice: (quietMs: number) => void = () => undefined;
  private onStop: (quietMs: number) => void = () => undefined;
  private onResume: () => void = () => undefined;

  constructor(o: QuietWatchOptions = {}) {
    this.noticeMs = o.noticeMs ?? QUIET_NOTICE_MS;
    this.stopMs = Math.max(o.stopMs ?? QUIET_STOP_MS, this.noticeMs);
    this.checkMs = o.checkMs ?? Math.max(50, Math.min(10_000, Math.floor(this.noticeMs / 10)));
    this.now = o.now ?? Date.now;
    this.last = this.now();
  }

  touch(): void {
    this.last = this.now();
    if (this.noticed) {
      this.noticed = false;
      if (!this.stopped) this.onResume();
    }
  }

  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      this.last = this.now();
      this.noticed = false;
    };
  }

  start(h: {
    onNotice: (quietMs: number) => void;
    onStop: (quietMs: number) => void;
    onResume?: () => void;
  }): void {
    this.onResume = h.onResume ?? (() => undefined);
    this.onNotice = h.onNotice;
    this.onStop = h.onStop;
    this.last = this.now();
    this.noticed = false;
    this.stop();
    this.stopped = false;
    this.timer = setInterval(() => this.check(), this.checkMs);
    this.timer.unref?.();
  }

  check(): void {
    if (this.stopped || this.holds > 0) return;
    const quiet = this.now() - this.last;
    if (quiet >= this.stopMs) {
      this.stopped = true;
      this.stop();
      this.onStop(quiet);
    } else if (quiet >= this.noticeMs && !this.noticed) {
      this.noticed = true;
      this.onNotice(quiet);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { AsyncLocalStorage } from "node:async_hooks";

export class IntakeQueue {
  private tail: Promise<void> = Promise.resolve();
  private readonly inside = new AsyncLocalStorage<true>();
  private pending = 0;

  run<T>(job: () => T | Promise<T>): Promise<T> {
    if (this.inside.getStore()) {
      try {
        return Promise.resolve(job());
      } catch (e) {
        return Promise.reject(e);
      }
    }
    this.pending++;
    const p = this.tail.then(() => this.inside.run(true, job));
    this.tail = p.then(
      () => undefined,
      () => undefined,
    );
    return p.finally(() => {
      this.pending--;
    });
  }

  get size(): number {
    return this.pending;
  }

  idle(): Promise<void> {
    return this.tail;
  }
}

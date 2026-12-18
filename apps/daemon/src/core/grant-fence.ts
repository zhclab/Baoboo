// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { pinRoots, pinsHold, type PinnedRoot } from "./path-identity.js";

export class GrantFenceError extends Error {}

export class GrantFence {
  private key: string | undefined;
  private pins: PinnedRoot[] = [];

  check(roots: readonly string[]): void {
    const list = [...new Set(roots)].sort();
    const key = list.join("\0");
    if (this.key === undefined) {
      this.key = key;
      this.pins = pinRoots(list).filter((p) => p.anchor?.real !== undefined);
    } else if (key !== this.key) {
      throw new GrantFenceError("the folders the run may use changed between attempts");
    }
    this.holds();
  }

  holds(): void {
    const moved = pinsHold(this.pins);
    if (moved)
      throw new GrantFenceError(`a folder the run may use was moved or replaced: ${moved.path}`);
  }
}

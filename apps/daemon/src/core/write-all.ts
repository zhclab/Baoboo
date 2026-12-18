// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";

export function writeAllSync(
  fd: number,
  buf: Uint8Array,
  off: number,
  len: number,
  pos?: number,
): void {
  for (let done = 0; done < len;) {
    const n = fs.writeSync(fd, buf, off + done, len - done, pos === undefined ? null : pos + done);
    if (n <= 0)
      throw Object.assign(new Error("writing stopped: the disk took no more bytes"), {
        code: "EIO",
        stalled: true,
      });
    done += n;
  }
}

export const isWriteStalled = (e: unknown): boolean =>
  typeof e === "object" && e !== null && (e as { stalled?: unknown }).stalled === true;

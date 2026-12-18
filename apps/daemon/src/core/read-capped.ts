// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { RELEASE_LIMITS } from "@baoboo/protocol/release-accept";
export const UPDATE_LIMITS = {
  packageBytes: 256 * 1024 * 1024,
  signedFileBytes: RELEASE_LIMITS.signedFileBytes,
  noteBytes: RELEASE_LIMITS.noteBytes,
} as const;

export async function readCapped(res: Response, cap: number): Promise<Buffer> {
  const tooLarge = () => new Error("the download was larger than expected, so it was stopped");
  if (Number(res.headers.get("content-length") ?? "0") > cap) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    n += value.byteLength;
    if (n > cap) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    parts.push(value);
  }
}

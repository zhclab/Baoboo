// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";

export function heldContentShaOf(text: string | null, fileSha256Hex: string | null): string {
  const h = crypto.createHash("sha256");
  h.update(text ?? "", "utf8");
  h.update("\0");
  if (fileSha256Hex !== null) h.update(fileSha256Hex);
  return h.digest("hex");
}

export function heldContentShaFd(text: string | null, fd: number | null): string {
  if (fd === null) return heldContentShaOf(text, null);
  const f = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(1 << 16);
  for (let pos = 0; ;) {
    const n = fs.readSync(fd, buf, 0, buf.length, pos);
    if (n === 0) break;
    f.update(buf.subarray(0, n));
    pos += n;
  }
  return heldContentShaOf(text, f.digest("hex"));
}

export function heldContentSha(text: string | null, filePath: string | null): string | null {
  if (!filePath) return heldContentShaFd(text, null);
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    return heldContentShaFd(text, fd);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export class HeldContentChanged extends Error {
  constructor() {
    super("The content changed after the owner approved it; nothing was sent.");
    this.name = "HeldContentChanged";
  }
}

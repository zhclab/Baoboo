// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { scanForOthers } from "../tasks/secret-unlabelled.js";
import { ownSecretInBytes, ownSecretMaxBytes } from "../core/own-secrets.js";
import { messageTypeFor, readRange } from "./files.js";

export const SCAN_MAX_BYTES = 2 * 1024 * 1024;
export const MEDIA_SCAN_MAX_BYTES = 64 * 1024 * 1024;
export const MEDIA_RUN_MIN = 24;
const MEDIA_OVERLAP = 8 * 1024;

export function mediaTextRuns(data: Buffer): string {
  const runs: string[] = [];
  let start = -1;
  const flush = (end: number): void => {
    if (start >= 0 && end - start >= MEDIA_RUN_MIN) runs.push(data.toString("latin1", start, end));
    start = -1;
  };
  for (let i = 0; i < data.length; i++) {
    const c = data[i]!;
    const printable = (c >= 0x20 && c < 0x7f) || c === 0x09;
    if (printable) {
      if (start < 0) start = i;
    } else flush(i);
  }
  flush(data.length);
  start = -1;
  let chars: string[] = [];
  const flush16 = (): void => {
    if (chars.length >= MEDIA_RUN_MIN) runs.push(chars.join(""));
    chars = [];
  };
  for (let i = 0; i + 1 < data.length;) {
    const c = data[i]!;
    if (c >= 0x20 && c < 0x7f && data[i + 1] === 0) {
      chars.push(String.fromCharCode(c));
      i += 2;
    } else {
      flush16();
      i += 1;
    }
  }
  flush16();
  return runs.join("\n");
}

const mediaHidesSecret = (data: Buffer): boolean =>
  mediaTextRuns(data)
    .split("\n")
    .some((r) => r !== "" && scanForOthers(r).hit);

export type FileScan = { ok: true } | { ok: false; why: "secret" | "unscannable" };

export const FILE_SECRET_REFUSED =
  "Not sent: this file looks like it holds a key or password. Send the answer in text, without the secret.";
export const FILE_UNSCANNABLE_REFUSED =
  "Not sent: Baoboo can't check this kind of file for keys, so it stays here. Send the answer in text instead.";

export function fileScanRefusal(s: FileScan): string | undefined {
  if (s.ok) return undefined;
  return s.why === "secret" ? FILE_SECRET_REFUSED : FILE_UNSCANNABLE_REFUSED;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export function readableText(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  try {
    return utf8.decode(data);
  } catch {
    return undefined;
  }
}

export function scanBytesForOthers(
  data: Buffer,
  o: { media?: boolean; ownOnly?: boolean } = {},
): FileScan {
  if (ownSecretInBytes(data)) return { ok: false, why: "secret" };
  if (o.ownOnly === true) return { ok: true };
  if (o.media === true) {
    if (data.length > MEDIA_SCAN_MAX_BYTES) return { ok: false, why: "unscannable" };
    for (let at = 0; at < data.length; at += SCAN_MAX_BYTES)
      if (
        mediaHidesSecret(
          data.subarray(at, Math.min(data.length, at + SCAN_MAX_BYTES + MEDIA_OVERLAP)),
        )
      )
        return { ok: false, why: "secret" };
    return { ok: true };
  }
  if (data.length > SCAN_MAX_BYTES) return { ok: false, why: "unscannable" };
  const text = readableText(data);
  if (text === undefined) return { ok: false, why: "unscannable" };
  return scanForOthers(text).hit ? { ok: false, why: "secret" } : { ok: true };
}

export function scanFileForOthers(
  fd: number,
  mime: string,
  o: { ownOnly?: boolean } = {},
): FileScan {
  const size = fs.fstatSync(fd).size;
  const media = messageTypeFor(fd, mime) !== "file";
  if (o.ownOnly !== true && !media && size > SCAN_MAX_BYTES)
    return { ok: false, why: "unscannable" };
  if (o.ownOnly !== true && media && size > MEDIA_SCAN_MAX_BYTES)
    return { ok: false, why: "unscannable" };
  if (size > SCAN_MAX_BYTES) {
    const step = SCAN_MAX_BYTES;
    const overlap = ownSecretMaxBytes();
    for (let at = 0; at < size; at += step) {
      const part = readRange(fd, at, Math.min(step + overlap, size - at));
      if (ownSecretInBytes(part)) return { ok: false, why: "secret" };
      if (o.ownOnly !== true && media) {
        const wide = readRange(fd, at, Math.min(step + MEDIA_OVERLAP, size - at));
        if (mediaHidesSecret(wide)) return { ok: false, why: "secret" };
      }
    }
    return { ok: true };
  }
  return scanBytesForOthers(readRange(fd, 0, size), { media, ownOnly: o.ownOnly });
}

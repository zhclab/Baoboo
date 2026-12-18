// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { MASK } from "@baoboo/protocol";

export const OWN_SECRET_MIN = 16;

const values = new Map<string, number>();

export function registerOwnSecret(value: string | undefined | null): () => void {
  const v = typeof value === "string" ? value : "";
  if (v.length < OWN_SECRET_MIN) return () => undefined;
  values.set(v, (values.get(v) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (values.get(v) ?? 1) - 1;
    if (n <= 0) values.delete(v);
    else values.set(v, n);
  };
}

export function registerPemSecret(pem: string | Buffer | undefined | null): void {
  const text = pem === undefined || pem === null ? "" : String(pem);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("-----"));
  if (lines.length === 0) return;
  registerOwnSecret(lines.join(""));
  for (const l of lines) registerOwnSecret(l);
}

export function ownSecretCount(): number {
  return values.size;
}

export function clearOwnSecrets(): void {
  values.clear();
}

export function ownSecretSpans(text: string): Array<{ start: number; end: number; kind: string }> {
  const t = String(text ?? "");
  const out: Array<{ start: number; end: number; kind: string }> = [];
  if (values.size === 0 || t.length < OWN_SECRET_MIN) return out;
  for (const v of values.keys()) {
    let at = t.indexOf(v);
    while (at >= 0) {
      out.push({ start: at, end: at + v.length, kind: "own_token" });
      at = t.indexOf(v, at + v.length);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function ownSecretInBytes(data: Buffer): boolean {
  if (values.size === 0 || data.length < OWN_SECRET_MIN) return false;
  for (const v of values.keys()) {
    if (data.includes(v, 0, "utf8")) return true;
    const le = Buffer.from(v, "utf16le");
    if (data.includes(le)) return true;
    if (data.includes(Buffer.from(le).swap16())) return true;
  }
  return false;
}

export function ownSecretMaxBytes(): number {
  let n = 0;
  for (const v of values.keys()) n = Math.max(n, Buffer.byteLength(v, "utf16le"));
  return n;
}

export function redactOwnSecrets(text: string): { text: string; count: number } {
  const spans = ownSecretSpans(text);
  if (spans.length === 0) return { text, count: 0 };
  let out = "";
  let at = 0;
  let count = 0;
  for (const s of spans) {
    if (s.start < at) {
      at = Math.max(at, s.end);
      continue;
    }
    out += text.slice(at, s.start) + MASK;
    at = s.end;
    count++;
  }
  return { text: out + text.slice(at), count };
}

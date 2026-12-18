// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { Buffer } from "node:buffer";

export function canonicalKey(k) {
  if (typeof k !== "string" || !/^[A-Za-z0-9+/_-]{43}={0,1}$/.test(k)) return undefined;
  const raw = Buffer.from(k.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return raw.length === 32 ? raw.toString("base64") : undefined;
}

export function sameKeyListed(k, list) {
  const c = canonicalKey(k);
  return c !== undefined && list.some((l) => canonicalKey(l) === c);
}

export function watchKeysOf(raw, release) {
  const out = [];
  for (const k of Array.isArray(raw) ? raw : []) {
    const c = canonicalKey(k);
    if (c && !out.includes(c) && !sameKeyListed(c, release)) out.push(c);
  }
  return out;
}

export function measureKeysOf(raw, release, watch) {
  return watchKeysOf(raw, [...release, ...watch]);
}

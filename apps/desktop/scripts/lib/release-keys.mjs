// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_DIR } from "./paths.mjs";
import { measureKeysOf, watchKeysOf } from "../../../daemon/scripts/lib/key-bytes.mjs";

export const RELEASE_KEYS_FILE = path.resolve(DESKTOP_DIR, "../daemon/packaging/release-keys.json");

export function releaseKeys(file = RELEASE_KEYS_FILE) {
  const keys = JSON.parse(fs.readFileSync(file, "utf8")).keys ?? [];
  return keys.filter((k) => typeof k === "string" && Buffer.from(k, "base64").length === 32);
}

export function watchKeys(file = RELEASE_KEYS_FILE) {
  return watchKeysOf(JSON.parse(fs.readFileSync(file, "utf8")).watch_keys, releaseKeys(file));
}

export function measureKeys(file = RELEASE_KEYS_FILE) {
  return measureKeysOf(
    JSON.parse(fs.readFileSync(file, "utf8")).measure_keys,
    releaseKeys(file),
    watchKeys(file),
  );
}

export const releaseKeysDefine = (file = RELEASE_KEYS_FILE) => ({
  __BAOBOO_RELEASE_PUBKEYS__: JSON.stringify(releaseKeys(file)),
  __BAOBOO_WATCH_PUBKEYS__: JSON.stringify(watchKeys(file)),
  __BAOBOO_MEASURE_PUBKEYS__: JSON.stringify(measureKeys(file)),
});

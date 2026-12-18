// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { releaseKeysDefine, watchKeys } from "../scripts/lib/release-keys.mjs";

const key = (b: number): string => Buffer.alloc(32, b).toString("base64");

describe("the desktop sidecar carries the watch public keys", () => {
  it("bakes watch_keys, leaving out anything that is not a key or is a release key", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-desk-"));
    try {
      const file = path.join(dir, "release-keys.json");
      fs.writeFileSync(file, JSON.stringify({ keys: [key(1)], watch_keys: [key(1), key(2), "x"] }));
      expect(watchKeys(file)).toEqual([key(2)]);
      const unpadded = key(1).replace(/=+$/, "");
      const urlSafe = Buffer.alloc(32, 1).toString("base64url");
      fs.writeFileSync(
        file,
        JSON.stringify({ keys: [key(1)], watch_keys: [unpadded, urlSafe, key(2)] }),
      );
      expect(watchKeys(file)).toEqual([key(2)]);
      expect(JSON.parse(releaseKeysDefine(file).__BAOBOO_WATCH_PUBKEYS__)).toEqual([key(2)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

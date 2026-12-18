// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bundleSidecar } from "../scripts/lib/sidecar-bundle.mjs";
import { releaseKeys, releaseKeysDefine } from "../scripts/lib/release-keys.mjs";

const desktop = path.resolve(import.meta.dirname, "..");

async function bundled(defines: Record<string, string>): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-keys-"));
  try {
    const outfile = path.join(dir, "main.mjs");
    await bundleSidecar({
      outfile,
      release: true,
      platform: "darwin",
      arch: "arm64",
      defines,
      logLevel: "silent",
    });
    return fs.readFileSync(outfile, "utf8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("the desktop sidecar carries the release public keys", () => {
  it("lists exactly the keys of apps/daemon/packaging/release-keys.json", () => {
    const file = JSON.parse(
      fs.readFileSync(path.join(desktop, "../daemon/packaging/release-keys.json"), "utf8"),
    ) as { keys: string[] };
    expect(releaseKeys()).toEqual(file.keys);
    expect(releaseKeys().length).toBeGreaterThan(0);
    expect(JSON.parse(releaseKeysDefine().__BAOBOO_RELEASE_PUBKEYS__)).toEqual(file.keys);
  });

  it("build-sidecar.mjs bakes them into the bundle it builds", () => {
    const src = fs.readFileSync(path.join(desktop, "scripts/build-sidecar.mjs"), "utf8");
    expect(src).toMatch(/\.\.\.releaseKeysDefine\(\)/);
  });

  it(
    "a bundle built with the define holds every key; one built without it holds none (the old app)",
    { timeout: 60_000 },
    async () => {
      const keys = releaseKeys();
      const withKeys = await bundled(releaseKeysDefine());
      for (const k of keys) expect(withKeys).toContain(k);
      expect(withKeys).not.toMatch(/typeof __BAOBOO_RELEASE_PUBKEYS__/);
      const without = await bundled({});
      for (const k of keys) expect(without).not.toContain(k);
      expect(without).toMatch(/typeof __BAOBOO_RELEASE_PUBKEYS__/);
    },
  );
});

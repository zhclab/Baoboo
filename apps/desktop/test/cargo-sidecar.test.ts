// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sidecarMissing } from "../scripts/lib/sidecar-present.mjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("cargo.mjs and the sidecar", () => {
  it("a missing sidecar file is seen; a complete one is not rebuilt", () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-dist-"));
    try {
      expect(sidecarMissing(dist, "arm64", "darwin")).toBe(true);
      for (const f of [
        "sidecar/main.mjs",
        "sidecar/better_sqlite3.node",
        "bin/baoboo-node-aarch64-apple-darwin",
      ]) {
        fs.mkdirSync(path.dirname(path.join(dist, f)), { recursive: true });
        fs.writeFileSync(path.join(dist, f), "x");
      }
      expect(sidecarMissing(dist, "arm64", "darwin")).toBe(false);
      expect(sidecarMissing(dist, "x64", "darwin")).toBe(true);
      fs.rmSync(path.join(dist, "sidecar/better_sqlite3.node"));
      expect(sidecarMissing(dist, "arm64", "darwin")).toBe(true);
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });
  it("cargo.mjs builds it before cargo runs", () => {
    const src = fs.readFileSync(path.join(desktop, "scripts/cargo.mjs"), "utf8");
    const build = src.indexOf(
      'if (sidecarMissing()) await run("node", ["scripts/build-sidecar.mjs"]',
    );
    expect(build).toBeGreaterThan(-1);
    expect(build).toBeLessThan(src.indexOf('await run("cargo"'));
  });
});

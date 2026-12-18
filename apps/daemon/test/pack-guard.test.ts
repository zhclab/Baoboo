// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const daemon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pack = (args: string[]) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "pack-guard-"));
  try {
    return spawnSync(
      process.execPath,
      [path.join(daemon, "scripts/pack-dist.mjs"), "--out", out, "--no-shrinkwrap", ...args],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH },
        timeout: 60_000,
      },
    );
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
};

describe("pack-dist --test-state-dir guard", () => {
  it("refused without a throwaway key list", () => {
    const r = pack(["--unsigned", "--test-state-dir", "/tmp/x"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(
      /--test-state-dir is only for a test pack signed with a throwaway key/,
    );
  });
  it("refused with the official key list named explicitly", () => {
    const r = pack([
      "--unsigned",
      "--keys",
      path.join(daemon, "packaging/release-keys.json"),
      "--test-state-dir",
      "/tmp/x",
    ]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--test-state-dir is only for a test pack/);
  });
  it("refused with --keychain even with a throwaway key list", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "pack-keys-"));
    try {
      const keys = path.join(d, "keys.json");
      fs.writeFileSync(keys, JSON.stringify({ keys: [Buffer.alloc(32, 7).toString("base64")] }));
      const r = pack(["--unsigned", "--keychain", "--keys", keys, "--test-state-dir", "/tmp/x"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/--test-state-dir is only for a test pack/);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

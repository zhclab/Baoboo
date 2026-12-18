// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER, OFFICIAL_SERVER_ONLY, pairServer, serverUrl } from "../src/core/config.js";
import { officialServerOnly } from "../src/core/buildflags.js";

const daemon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const official = DEFAULT_SERVER.replace(/\/+$/, "");
const other = "http://127.0.0.1:9";

describe("the server a build connects to", () => {
  it("a release build: always the official server, whatever the environment or the settings file say", () => {
    expect(
      serverUrl({ server: "https://elsewhere.example.org" }, { BAOBOO_SERVER: other }, true),
    ).toBe(official);
    expect(serverUrl({ server: "https://elsewhere.example.org" }, {}, true)).toBe(official);
  });
  it("a source run or a test pack: BAOBOO_SERVER, else the settings file", () => {
    expect(
      serverUrl({ server: "https://elsewhere.example.org/" }, { BAOBOO_SERVER: other }, false),
    ).toBe(other);
    expect(serverUrl({ server: "https://elsewhere.example.org/" }, {}, false)).toBe(
      "https://elsewhere.example.org",
    );
  });
  it("`pair --server`: a release refuses any address but the official one; a source run follows it", () => {
    expect(() => pairServer(other, { server: official }, {}, true)).toThrow(OFFICIAL_SERVER_ONLY);
    expect(pairServer(`${official}/`, { server: official }, { BAOBOO_SERVER: other }, true)).toBe(
      official,
    );
    expect(
      pairServer(undefined, { server: "https://x.example.org" }, { BAOBOO_SERVER: other }, true),
    ).toBe(official);
    expect(pairServer(other, { server: official }, {}, false)).toBe(other);
    expect(pairServer(undefined, { server: official }, { BAOBOO_SERVER: other }, false)).toBe(
      other,
    );
  });
  it("only a release build is locked (a source run has no test-pack flag baked in)", () => {
    expect(officialServerOnly(true)).toBe(true);
    expect(officialServerOnly(false)).toBe(false);
  });
});

describe("pack-dist --test-any-server guard", () => {
  const pack = (args: string[]) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pack-"));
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
  it("refused without a throwaway key list, and with the official key list", () => {
    const a = pack(["--unsigned", "--test-any-server"]);
    expect(a.status).not.toBe(0);
    expect(a.stderr).toMatch(
      /--test-any-server is only for a test pack signed with a throwaway key/,
    );
    const b = pack([
      "--unsigned",
      "--keys",
      path.join(daemon, "packaging/release-keys.json"),
      "--test-any-server",
    ]);
    expect(b.status).not.toBe(0);
    expect(b.stderr).toMatch(/--test-any-server is only for a test pack/);
  });
});

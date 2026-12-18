// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NODE_SHA256,
  NODE_VERSION,
  ensureNode,
  ensureNodeWin,
  nodeTarballName,
  nodeWinZipName,
  pinnedSha256,
} from "../scripts/lib/node-dist.mjs";

afterEach(() => vi.unstubAllGlobals());

function fakeFetch(bytes: string) {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (u: string) => {
    urls.push(u);
    return new Response(bytes);
  });
  return urls;
}

describe("pinned Node runtime checksums", () => {
  it("pins every runtime file the builds use, for the version they use", () => {
    for (const a of ["arm64", "x64"]) {
      expect(pinnedSha256(NODE_VERSION, nodeTarballName(NODE_VERSION, a))).toMatch(
        /^[0-9a-f]{64}$/,
      );
      expect(pinnedSha256(NODE_VERSION, nodeWinZipName(NODE_VERSION, a))).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(Object.keys(NODE_SHA256)).toEqual([NODE_VERSION]);
  });

  it("a download that is not the pinned file is refused; no checksum list is fetched", async () => {
    const urls = fakeFetch("not node");
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-node-"));
    await expect(ensureNode({ arch: "arm64", cacheDir, override: undefined })).rejects.toThrow(
      /checksum mismatch/,
    );
    expect(urls).toEqual([
      `https://nodejs.org/dist/v${NODE_VERSION}/${nodeTarballName(NODE_VERSION, "arm64")}`,
    ]);
    expect(fs.existsSync(path.join(cacheDir, nodeTarballName(NODE_VERSION, "arm64")))).toBe(false);
    await expect(ensureNodeWin({ arch: "x64", cacheDir })).rejects.toThrow(/checksum mismatch/);
    expect(urls.some((u) => /SHASUMS/.test(u))).toBe(false);
  });

  it("a version with no pinned checksums stops before downloading anything", async () => {
    const urls = fakeFetch("x");
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-node-"));
    await expect(
      ensureNode({ arch: "x64", cacheDir, version: "22.99.0", override: undefined }),
    ).rejects.toThrow(/no pinned checksum/);
    expect(urls).toEqual([]);
  });
});

describe("cargo --locked", () => {
  it("build-app passes --locked to cargo through tauri build", () => {
    const src = fs.readFileSync(path.join(__dirname, "../scripts/build-app.mjs"), "utf8");
    expect(src).toMatch(/args\.push\("--", "--locked"\);\nawait run\("pnpm", args/);
  });
});

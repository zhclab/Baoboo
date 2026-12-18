// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), "utf8");

const RELEASE_KEY = "x+8Kvv0BSF+zHggTOdugkZXVWYkUDhCO0LuaEpCtWz4=";
const OLD_KEY = "LE/LbPot7Utd4i8B7wrYo2EQc+ixKbw4LdcvyeF0PNg=";
const UPDATER_PUB =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDdCNkE0NUY1QkU5OEZBNUIKUldSYitwaSs5VVZxZTRjYTUrZGRLV2VEbXA1VmFBS2VSZ3Z2cTNKUTFiMWVjYnFweHBnSFFicDQK";
const UPDATER_KEY_ID = "7B6A45F5BE98FA5B";

const releaseKeys = (): string[] =>
  (JSON.parse(read("apps/daemon/packaging/release-keys.json")) as { keys: string[] }).keys;

describe("the pinned release and updater keys", () => {
  it("release-keys.json lists exactly the new release key (a raw 32-byte Ed25519 public key)", () => {
    expect(releaseKeys()).toEqual([RELEASE_KEY]);
    expect(Buffer.from(RELEASE_KEY, "base64")).toHaveLength(32);
  });

  it("the old key appears nowhere outside the 0.2.10 history pin", () => {
    const files = [
      "apps/daemon/packaging/release-keys.json",
      "tools/install/site/download-mac.html",
      "apps/desktop/src-tauri/src/update.rs",
      "apps/desktop/src-tauri/tauri.conf.json",
    ];
    for (const f of files) expect(read(f), f).not.toContain(OLD_KEY);
  });

  it("the website's Mac download block trusts exactly release-keys.json", () => {
    const m = /data-keys="([^"]*)"/.exec(read("tools/install/site/download-mac.html"));
    expect((m?.[1] ?? "").split(" ")).toEqual(releaseKeys());
  });

  it("the desktop app's Rust test pins the same list as release-keys.json", () => {
    const src = read("apps/desktop/src-tauri/src/update.rs");
    const i = src.indexOf("fn the_embedded_release_key_is_the_cli_one");
    expect(i).toBeGreaterThan(0);
    const body = src.slice(i, src.indexOf("#[test]", i));
    const listed = [...body.matchAll(/"([A-Za-z0-9+/]{43}=)"/g)].map((x) => x[1]);
    expect(listed).toEqual(releaseKeys());
    expect(src).toContain('include_str!("../../../daemon/packaging/release-keys.json")');
  });

  it("tauri.conf.json pins the updater public key: a minisign Ed25519 key with the handed-over key id", () => {
    const conf = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")) as {
      plugins: { updater: { pubkey: string } };
    };
    expect(conf.plugins.updater.pubkey).toBe(UPDATER_PUB);
    const text = Buffer.from(UPDATER_PUB, "base64").toString("utf8");
    const [comment, key] = text.trim().split("\n");
    expect(comment).toBe(`untrusted comment: minisign public key: ${UPDATER_KEY_ID}`);
    const raw = Buffer.from(key ?? "", "base64");
    expect(raw).toHaveLength(42);
    expect(raw.subarray(0, 2).toString("latin1")).toBe("Ed");
    expect(Buffer.from(raw.subarray(2, 10)).reverse().toString("hex").toUpperCase()).toBe(
      UPDATER_KEY_ID,
    );
  });
});

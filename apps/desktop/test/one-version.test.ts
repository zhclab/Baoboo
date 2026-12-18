// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (f: string) => fs.readFileSync(path.join(repo, f), "utf8");
const json = (f: string) => JSON.parse(read(f)) as { version?: string };
const semver = (v: string) => v.split(".").map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
};

describe("one release version", () => {
  const source = json("apps/daemon/package.json").version!;

  it("every place that declares it says the same as apps/daemon/package.json", () => {
    const cargoToml = /^\[package\][^[]*?^version = "([^"]+)"/m.exec(
      read("apps/desktop/src-tauri/Cargo.toml"),
    )?.[1];
    const cargoLock = /name = "baoboo-desktop"\nversion = "([^"]+)"/.exec(
      read("apps/desktop/src-tauri/Cargo.lock"),
    )?.[1];
    expect({
      "apps/desktop/package.json": json("apps/desktop/package.json").version,
      "apps/desktop/src-tauri/tauri.conf.json": json("apps/desktop/src-tauri/tauri.conf.json")
        .version,
      "apps/desktop/src-tauri/Cargo.toml": cargoToml,
      "apps/desktop/src-tauri/Cargo.lock": cargoLock,
    }).toEqual({
      "apps/desktop/package.json": source,
      "apps/desktop/src-tauri/tauri.conf.json": source,
      "apps/desktop/src-tauri/Cargo.toml": source,
      "apps/desktop/src-tauri/Cargo.lock": source,
    });
    expect(json("apps/desktop/src-tauri/tauri.windows.conf.json").version).toBeUndefined();
  });

  it("it is a release version, at least 0.3.0 (the first public release)", () => {
    expect(source).toMatch(/^\d+\.\d+\.\d+$/);
    expect(newer("0.3.0", source)).toBe(false);
  });
});

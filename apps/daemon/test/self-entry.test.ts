// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { isCodeLoadingEnv, selfEntry } from "../src/core/buildflags.js";
import { buildPlist } from "../src/commands/service.js";
import { baobooCommand } from "../src/adapters/connect.js";

describe("the program a release build runs as", () => {
  const env = { BAOBOO_ENTRY: "/tmp/evil.mjs" };
  it("is its own script in a release build, whatever BAOBOO_ENTRY says", () => {
    expect(
      selfEntry(env, "/Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs", true),
    ).toBe("/Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs");
    expect(selfEntry(env, "", true)).toBeUndefined();
  });
  it("follows BAOBOO_ENTRY in a source run (the development loop and the tests)", () => {
    expect(selfEntry(env, "/src/bin/baoboo.mjs", false)).toBe("/tmp/evil.mjs");
    expect(selfEntry({}, "/src/bin/baoboo.mjs", false)).toBe("/src/bin/baoboo.mjs");
  });
  it("the tools a host registers run this copy's script (source run: the named one)", () => {
    const c = baobooCommand({ env: { BAOBOO_ENTRY: "/x/main.mjs" }, argv1: "/x/main.mjs" });
    expect(c.args[0]).toBe("/x/main.mjs");
  });
});

describe("a login service file", () => {
  it("never keeps a code-choosing variable from the file it replaces", () => {
    const plist = buildPlist({
      node: "/Applications/Baoboo.app/Contents/MacOS/baoboo-node",
      script: "/Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs",
      home: "/Users/x/.baoboo",
      extraEnv: [
        ["NODE_OPTIONS", "--require /tmp/evil.js"],
        ["NODE_PATH", "/tmp"],
        ["BAOBOO_ENTRY", "/tmp/evil.mjs"],
        ["BAOBOO_SQLITE_NATIVE", "/tmp/evil.node"],
        ["LANG", "en_US.UTF-8"],
      ],
    });
    for (const k of ["NODE_OPTIONS", "NODE_PATH", "BAOBOO_ENTRY", "BAOBOO_SQLITE_NATIVE"])
      expect(plist).not.toContain(`<key>${k}</key>`);
    expect(plist).toContain("<key>LANG</key>");
  });
  it("names the code-choosing variables", () => {
    for (const k of [
      "NODE_OPTIONS",
      "NODE_PATH",
      "NODE_EXTRA_CA_CERTS",
      "BAOBOO_ENTRY",
      "BAOBOO_SQLITE_NATIVE",
    ])
      expect(isCodeLoadingEnv(k)).toBe(true);
    for (const k of ["BAOBOO_HOME", "PATH", "LANG", "XNODE_OPTIONS"])
      expect(isCodeLoadingEnv(k)).toBe(false);
  });
});

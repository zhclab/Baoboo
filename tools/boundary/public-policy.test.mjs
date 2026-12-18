// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bundleFindings, strayImporters } from "./bundles.mjs";
import { publicPolicy } from "./public-policy.mjs";

const privateFixture = {
  files: ["apps/daemon/src/domain/restricted-part.ts"],
  importers: ["apps/daemon/src/domain/authorized.ts"],
  strings: ["known phrase", "BOUNDARY_MARKER"],
  capabilities: [{ array: "permittedSlots", never: ["slot.synthetic"] }],
};

describe("name-free public boundary policy", () => {
  const policy = publicPolicy(privateFixture);
  it("keeps each bundle assertion with neither spellings nor importer paths in the manifest", () => {
    const valid = 'var permittedSlots = ["slot.ok"];\n';
    expect(bundleFindings(valid, [], policy)).toEqual([]);
    for (const [text, inputs] of [
      [valid, privateFixture.files],
      [valid + "// ../domain/restricted-part.ts\n", []],
      [valid + "// domain/restricted-part.ts\n", []],
      [valid + "fun(\x22beforeknown phraseafter\x22)", []],
      [valid + "BOUNDARY_MARKER", []],
      ['var permittedSlots = ["slot.synthetic"];', []],
      ['var unrelatedSlots = ["slot.ok"];', []],
    ]) {
      expect(bundleFindings(text, inputs, privateFixture)).toHaveLength(1);
      expect(bundleFindings(text, inputs, policy)).toHaveLength(1);
    }
    const json = JSON.stringify(policy);
    for (const title of [
      ...privateFixture.files,
      ...privateFixture.importers,
      ...privateFixture.strings,
      "restricted-part",
      "authorized.ts",
      "permittedSlots",
      "slot.synthetic",
    ])
      expect(json).not.toContain(title);
    for (const group of ["modules", "importers", "texts", "lists"]) {
      expect(() => bundleFindings(valid, [], { ...policy, [group]: [] })).toThrow("Invalid");
    }
  });

  it("catches ordinary and dynamic stray imports while retaining both ownership exceptions", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "boundary-policy-"));
    try {
      const dir = path.join(root, "apps/daemon/src/domain");
      fs.mkdirSync(dir, { recursive: true });
      const sample = 'import { a } from "./restricted-part.js";';
      for (const [name, text] of [
        ["restricted-part.ts", sample],
        ["authorized.ts", sample],
        ["stray.ts", sample],
        ["dynamic.ts", 'const m = import("./restricted-part.js");'],
        ["different.ts", 'import { a } from "./restricted-part-extra.js";'],
      ])
        fs.writeFileSync(path.join(dir, name), text);
      const src = path.dirname(dir);
      const target = ["dynamic.ts", "stray.ts"].map((f) => path.relative(root, path.join(dir, f)));
      expect(strayImporters(root, src, privateFixture).sort()).toEqual(target);
      expect(strayImporters(root, src, policy).sort()).toEqual(target);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

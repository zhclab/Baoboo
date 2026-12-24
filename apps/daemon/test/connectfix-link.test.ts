// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getApp } from "../src/adapters/apps/index.js";
import { listBackups, removeEntry, writeEntry } from "../src/adapters/connect.js";

let home: string;
beforeEach(() => void (home = fs.mkdtempSync(path.join(os.tmpdir(), "cs032-link-"))));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const ENTRY = { command: "/usr/local/bin/node", args: ["/opt/baoboo.mjs", "mcp"] };
const OWN = '{\n  "mine": true\n}\n';

describe("a linked settings file", () => {
  for (const id of ["cursor", "codex"]) {
    it(`${id}: connect and disconnect write and back up its target`, () => {
      const t = getApp(id)!.config!;
      const own = id === "cursor" ? OWN : 'model = "x"\n';
      const file = writeEntry(t, ENTRY, { home }).path;
      fs.rmSync(file);
      const target = path.join(home, "dotfiles", path.basename(file));
      fs.mkdirSync(path.dirname(target));
      fs.writeFileSync(target, own);
      fs.symlinkSync(path.relative(path.dirname(file), target), file);

      const added = writeEntry(t, ENTRY, { home });
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(target, "utf8")).toContain("baoboo");
      expect(path.dirname(added.backup!)).toBe(path.dirname(target));
      expect(fs.readFileSync(added.backup!, "utf8")).toBe(own);
      expect(listBackups(file)).toContain(added.backup);

      removeEntry(t, { home });
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(target, "utf8")).not.toContain("baoboo");
    });
  }

  it("a link whose target is not there yet: the file is made at the target", () => {
    const t = getApp("cursor")!.config!;
    const file = writeEntry(t, ENTRY, { home }).path;
    fs.rmSync(file);
    const target = path.join(home, "later.json");
    fs.symlinkSync(target, file);
    writeEntry(t, ENTRY, { home });
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toContain("baoboo");
  });
});

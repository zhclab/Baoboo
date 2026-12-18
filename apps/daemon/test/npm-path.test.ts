// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { npmCliFor } from "../src/core/auto-update.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-npm-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function layout(name: string, mode = 0o644): { node: string; cli: string } {
  const prefix = path.join(root, name);
  const node = path.join(prefix, "bin", "node");
  const cli = path.join(prefix, "lib", "node_modules", "npm", "bin", "npm-cli.js");
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(node, "");
  fs.writeFileSync(cli, "");
  fs.chmodSync(cli, mode);
  fs.chmodSync(path.dirname(cli), 0o755);
  return { node, cli };
}

describe("the npm the update runs", () => {
  it("is npm-cli.js next to this Node, by its absolute path", () => {
    const l = layout("ok");
    expect(npmCliFor(l.node)).toBe(fs.realpathSync(l.cli));
  });
  it("follows a linked Node to its real folder (Homebrew links bin/node into the Cellar)", () => {
    const l = layout("cellar");
    const link = path.join(root, "linkbin", "node");
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(l.node, link);
    expect(npmCliFor(link)).toBe(fs.realpathSync(l.cli));
  });
  it("is none when the script is missing or others can change it (no PATH fallback)", () => {
    expect(npmCliFor(path.join(root, "nothing", "bin", "node"))).toBeUndefined();
    expect(npmCliFor(layout("group", 0o664).node)).toBeUndefined();
    expect(npmCliFor(layout("world", 0o646).node)).toBeUndefined();
    const l = layout("open-folder");
    fs.chmodSync(path.dirname(l.cli), 0o777);
    expect(npmCliFor(l.node)).toBeUndefined();
    fs.chmodSync(path.dirname(l.cli), 0o755);
  });
  it("the update code names no npm by PATH", () => {
    const src = fs.readFileSync(
      path.join(import.meta.dirname, "../src/core/auto-update.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/sh\("npm"/);
    const upd = fs.readFileSync(
      path.join(import.meta.dirname, "../src/commands/update.ts"),
      "utf8",
    );
    expect(upd).not.toMatch(/spawn\("sh"/);
  });
});

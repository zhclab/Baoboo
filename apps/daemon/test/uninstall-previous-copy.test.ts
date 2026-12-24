// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { PREV_DIR_NAME } from "../src/core/update-guard.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "n4-"));
  dirs.push(d);
  return d;
};

async function uninstall(
  prefix: string,
  o: { code?: number; deleteKeys?: boolean; result?: string } = {},
): Promise<string> {
  const out: string[] = [];
  const userHome = tmp();
  expect(
    await uninstallCommand({
      home: path.join(tmp(), ".baoboo"),
      env: { HOME: userHome, ...(o.result ? { BAOBOO_UNINSTALL_RESULT: o.result } : {}) },
      deleteKeys: o.deleteKeys,
      out: (l) => out.push(l),
      deps: {
        service: async () => "none",
        stopBackground: async () => "none",
        stopPid: () => false,
        appLoginItem: async () => "none",
        userHome,
        isTty: false,
        programDir: path.join(prefix, "baoboo-cli"),
      },
    }),
  ).toBe(o.code ?? 0);
  return out.join("\n");
}

describe("uninstall removes the copy an update kept", () => {
  const program = () => {
    const prefix = tmp();
    fs.mkdirSync(path.join(prefix, "baoboo-cli"));
    fs.writeFileSync(path.join(prefix, "baoboo-cli", "cli.mjs"), "live");
    return { prefix, prev: path.join(prefix, PREV_DIR_NAME) };
  };
  it("the folder goes, the program stays for the npm step", async () => {
    const { prefix, prev } = program();
    fs.mkdirSync(path.join(prev, "dist"), { recursive: true });
    fs.writeFileSync(path.join(prev, "dist", "cli.mjs"), "old");
    const said = await uninstall(prefix);
    expect(fs.existsSync(prev)).toBe(false);
    expect(fs.existsSync(path.join(prefix, "baoboo-cli", "cli.mjs"))).toBe(true);
    expect(said).toContain("npm uninstall -g baoboo-cli");
  });
  it("a link by that name goes, what it points at stays", async () => {
    const { prefix, prev } = program();
    const elsewhere = tmp();
    fs.writeFileSync(path.join(elsewhere, "keep"), "mine");
    fs.symlinkSync(elsewhere, prev);
    await uninstall(prefix);
    expect(fs.existsSync(path.join(elsewhere, "keep"))).toBe(true);
    expect(() => fs.lstatSync(prev)).toThrow();
  });
  it.each([false, true])(
    "a copy that cannot be deleted is named, the removal is not complete, and the next run tries again (delete keys: %s)",
    async (deleteKeys) => {
      expect(
        process.getuid?.(),
        "root can delete from a read-only folder: run as an ordinary user",
      ).not.toBe(0);
      const { prefix, prev } = program();
      fs.mkdirSync(prev);
      const result = path.join(tmp(), "result");
      fs.chmodSync(prefix, 0o555);
      try {
        const said = await uninstall(prefix, { code: 3, deleteKeys, result });
        expect(said).toContain(`sudo rm -rf`);
        expect(said).toContain(prev);
        const told = fs.readFileSync(result, "utf8").split("\n");
        expect(told).toContain("verdict=incomplete");
        expect(told).toContain(`left=${prev}`);
      } finally {
        fs.chmodSync(prefix, 0o755);
      }
      await uninstall(prefix, { deleteKeys, result });
      expect(fs.existsSync(prev)).toBe(false);
      expect(fs.readFileSync(result, "utf8")).toContain("verdict=deleted");
    },
  );
});

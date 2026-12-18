// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { settleSwap, SWAP_NOTE } from "../src/core/swap-recovery.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function root() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-settle-"));
  dirs.push(r);
  const copy = (p: string, mark: string): void => {
    fs.mkdirSync(path.join(p, "bin"), { recursive: true });
    fs.writeFileSync(path.join(p, "bin", "baoboo.mjs"), mark);
  };
  const live = path.join(r, "baoboo-cli");
  const old = path.join(r, ".baoboo-cli-old.abc");
  const next = path.join(r, ".baoboo-cli-new.abc");
  const note = (id?: string): void =>
    fs.writeFileSync(
      path.join(r, SWAP_NOTE),
      `old=${old}\nnew=${next}\nversion=2.0.0\nold_id=${id ?? ""}\n`,
    );
  return { r, live, old, next, copy, note };
}

describe("settleSwap", () => {
  it("no note: nothing to do", () => {
    const t = root();
    expect(settleSwap(t.live)).toBe(true);
  });
  it("stopped between the renames: the earlier copy is put back", () => {
    const t = root();
    t.copy(t.old, "old");
    t.copy(t.next, "new");
    t.note(String(fs.lstatSync(t.old).ino));
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.readFileSync(path.join(t.live, "bin", "baoboo.mjs"), "utf8")).toBe("old");
    expect(fs.existsSync(path.join(t.r, SWAP_NOTE))).toBe(false);
  });
  it("the earlier copy is gone: the complete new one is moved in, and the note stays for the installer's start check", () => {
    const t = root();
    t.copy(t.next, "new");
    t.note("1");
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.readFileSync(path.join(t.live, "bin", "baoboo.mjs"), "utf8")).toBe("new");
    expect(fs.existsSync(path.join(t.r, SWAP_NOTE))).toBe(true);
  });
  it("nothing complete anywhere: reports false and keeps the note", () => {
    const t = root();
    t.note("1");
    expect(settleSwap(t.live)).toBe(false);
    expect(fs.existsSync(path.join(t.r, SWAP_NOTE))).toBe(true);
  });
  it("a live copy that is there is never touched, and the note stays for the installer's check (it knows the version)", () => {
    const t = root();
    t.copy(t.live, "live");
    t.copy(t.old, "old");
    t.note("1");
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.readFileSync(path.join(t.live, "bin", "baoboo.mjs"), "utf8")).toBe("live");
    expect(fs.existsSync(path.join(t.r, SWAP_NOTE))).toBe(true);
  });
  it("a folder nested inside one of the installer's, or a path with .. in it, is not moved", () => {
    const t = root();
    t.copy(path.join(t.old, "inner"), "x");
    fs.writeFileSync(
      path.join(t.r, SWAP_NOTE),
      `old=${path.join(t.old, "inner")}\nnew=${t.r}/x/../.baoboo-cli-new.a\nold_id=1\n`,
    );
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.existsSync(t.live)).toBe(false);
    expect(fs.existsSync(path.join(t.old, "inner"))).toBe(true);
  });
  it("the installer wrote its paths through a link to the folder: the earlier copy is still put back", () => {
    const t = root();
    const link = path.join(os.tmpdir(), `baoboo-settle-link-${process.pid}-${Date.now()}`);
    fs.symlinkSync(t.r, link);
    dirs.push(link);
    t.copy(t.old, "old");
    fs.writeFileSync(
      path.join(t.r, SWAP_NOTE),
      `old=${path.join(link, path.basename(t.old))}\nnew=${path.join(link, path.basename(t.next))}\nold_id=${fs.lstatSync(t.old).ino}\n`,
    );
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.readFileSync(path.join(t.live, "bin", "baoboo.mjs"), "utf8")).toBe("old");
  });
  it("a note that is not recognised moves nothing and stays for the installer's own checks", () => {
    const t = root();
    t.copy(t.old, "old");
    fs.writeFileSync(
      path.join(t.r, SWAP_NOTE),
      `old=${t.old}/../x/.baoboo-cli-old.z\nnew=/elsewhere/.baoboo-cli-new.z\nold_id=1\n`,
    );
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.existsSync(t.live)).toBe(false);
    expect(fs.existsSync(path.join(t.r, SWAP_NOTE))).toBe(true);
  });
  it("a note naming a folder this installer did not make moves nothing", () => {
    const t = root();
    const other = path.join(t.r, "precious");
    t.copy(other, "x");
    fs.writeFileSync(path.join(t.r, SWAP_NOTE), `old=${other}\nnew=${other}\nold_id=1\n`);
    expect(settleSwap(t.live)).toBe(true);
    expect(fs.existsSync(t.live)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
  });
});

describe("the program's start settles a cut-short swap before it decides anything", () => {
  it("guardStartup puts the earlier copy back when the live place is empty", async () => {
    const { guardStartup } = await import("../src/core/update-guard.js");
    const t = root();
    t.copy(t.old, "old");
    t.note(String(fs.lstatSync(t.old).ino));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-settle-home-"));
    dirs.push(home);
    await guardStartup({
      home,
      version: "1.0.0",
      out: () => undefined,
      service: false,
      restartExit: 75,
      live: t.live,
    });
    expect(fs.readFileSync(path.join(t.live, "bin", "baoboo.mjs"), "utf8")).toBe("old");
  });
});

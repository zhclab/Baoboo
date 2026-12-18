// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { pinRoots } from "../src/core/path-identity.js";
import { listFolderHooks, listPinnedProjectFolder } from "../src/tasks/list-folder.js";
import { parseNativeListReply, readNativeListing } from "../src/tasks/list-folder-native.js";
import { onlyOn } from "./platform-skip.js";

let fixture: string | undefined;
afterEach(() => {
  listFolderHooks.nativeRead = undefined;
  if (fixture) fs.rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

const wire = (x: unknown) => parseNativeListReply(Buffer.from(JSON.stringify(x)));
function setup() {
  fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dot-list-fixture-")));
  return fixture;
}

it("accepts bounded ordinary rows and the native leaf identity", () => {
  const rows = [
    { name: "report.txt", kind: "file", size: 4, mtimeMs: 1_000 },
    { name: "folder", kind: "dir", mtimeMs: 2_000 },
    { name: "shortcut", kind: "link" },
  ];
  expect(wire({ v: 1, ok: true, leaf: { dev: "3", ino: "9" }, rows })).toEqual({
    kind: "rows",
    leaf: { dev: 3n, ino: 9n },
    rows,
  });
  expect(wire({ v: 1, ok: false, code: "refused" })).toEqual({ kind: "refused", code: "refused" });
  expect(wire({ v: 1, ok: true, rows })).toEqual({ kind: "refused", code: "io" });
});

it("accepts ordinary listings up to the native 100,000-entry limit", () => {
  const rows = Array.from({ length: 100_000 }, (_, i) => ({
    name: `report-${i}.txt`,
    kind: "file",
    size: 4,
    mtimeMs: 1000,
  }));
  const listing = { v: 1, ok: true, leaf: { dev: "3", ino: "9" }, rows };
  const bytes = Buffer.from(JSON.stringify(listing));
  expect(bytes.length).toBeLessThan(16 * 1024 * 1024);
  const parsed = parseNativeListReply(bytes);
  expect(parsed.kind).toBe("rows");
  expect(parsed.kind === "rows" && parsed.rows.length).toBe(100_000);
  rows.push({ ...rows[0]!, name: "last.txt" });
  expect(wire(listing)).toEqual({ kind: "refused", code: "limit" });
});

it("distinguishes a missing helper from a present file that fails verification", async () => {
  const root = setup();
  const ownDir = path.join(root, "dist");
  const native = path.join(root, "native");
  fs.mkdirSync(ownDir);
  fs.mkdirSync(native);
  const options = { ownDir, release: true, sha256: "0".repeat(64) };
  expect(await readNativeListing(3, [], options)).toEqual({ kind: "missing" });
  fs.writeFileSync(path.join(native, "baoboo-list-helper"), "ordinary fixture", { mode: 0o500 });
  expect(await readNativeListing(3, [], options)).toEqual({ kind: "refused", code: "io" });
});

it.skipIf(onlyOn(["darwin"], "native folder listing integration"))(
  "passes the original root descriptor and only uses native rows",
  async () => {
    const root = setup();
    const sub = path.join(root, "sub");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "local.txt"), "ordinary fixture");
    const leaf = fs.statSync(sub, { bigint: true });
    const original = fs.statSync(root, { bigint: true });
    const native = vi.fn<NonNullable<typeof listFolderHooks.nativeRead>>(async (fd, parts) => {
      expect(parts).toEqual(["sub"]);
      const held = fs.fstatSync(fd, { bigint: true });
      expect([held.dev, held.ino]).toEqual([original.dev, original.ino]);
      return {
        kind: "rows",
        leaf,
        rows: [
          { name: "native.txt", kind: "file", size: 2, mtimeMs: 1_000 },
          { name: ".env", kind: "file", size: 1, mtimeMs: 1_000 },
          { name: "two\nlines", kind: "other" },
        ],
      };
    });
    listFolderHooks.nativeRead = native;
    const answer = await listPinnedProjectFolder(pinRoots([root])[0], "sub");
    expect(native).toHaveBeenCalledTimes(1);
    expect(answer).toMatchObject({ ok: true, text: expect.stringContaining("native.txt") });
    expect(JSON.stringify(answer)).not.toMatch(/local\.txt|\.env|two/);
  },
);

it.skipIf(onlyOn(["darwin"], "native folder listing integration"))(
  "allows the legacy read only when native reports absence",
  async () => {
    const root = setup();
    fs.writeFileSync(path.join(root, "report.txt"), "ordinary fixture");
    const pin = pinRoots([root])[0];
    listFolderHooks.nativeRead = async () => ({ kind: "refused", code: "refused" });
    expect(await listPinnedProjectFolder(pin, ".")).toEqual({
      ok: false,
      why: "that folder could not be read.",
    });
    const legacy = vi.spyOn(fsp, "readdir");
    try {
      listFolderHooks.nativeRead = async () => ({ kind: "refused", code: "limit" });
      expect(await listPinnedProjectFolder(pin, ".")).toEqual({
        ok: false,
        why: "that folder is too large to list at once. Try listing a smaller folder.",
      });
      expect(legacy).not.toHaveBeenCalled();
      listFolderHooks.nativeRead = async () => ({ kind: "missing" });
      expect(await listPinnedProjectFolder(pin, ".")).toMatchObject({
        ok: true,
        text: expect.stringContaining("report.txt"),
      });
    } finally {
      legacy.mockRestore();
    }
  },
);

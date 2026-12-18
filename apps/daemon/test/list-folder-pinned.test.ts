// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pinRoots } from "../src/core/path-identity.js";
import { listFolderHooks, listPinnedProjectFolder } from "../src/tasks/list-folder.js";

const dirs: string[] = [];
afterEach(() => {
  listFolderHooks.nativeRead = undefined;
  listFolderHooks.beforeList = undefined;
  listFolderHooks.afterNames = undefined;
  listFolderHooks.beforeRecheck = undefined;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("list_folder through the pinned project", () => {
  it("lists the pinned folder; after a rename and replacement it lists nothing", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pinned-listing-")));
    dirs.push(base);
    const proj = path.join(base, "proj");
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, "README.md"), "hi");
    const [pin] = pinRoots([proj]);
    const before = await listPinnedProjectFolder(pin, ".");
    expect(before.ok && before.text).toContain("README.md");
    fs.renameSync(proj, `${proj}.old`);
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, "Payroll.pdf"), "x");
    const after = await listPinnedProjectFolder(pin, ".");
    expect(after.ok).toBe(false);
    expect(JSON.stringify(after)).not.toContain("Payroll");
  });
  it("no pin: refused", async () => {
    expect((await listPinnedProjectFolder(undefined, ".")).ok).toBe(false);
  });
  it("a swap between the check and the listing is refused (project root)", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pinned-listing-")));
    dirs.push(base);
    const proj = path.join(base, "proj");
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, "README.md"), "hi");
    const [pin] = pinRoots([proj]);
    listFolderHooks.nativeRead = async () => ({ kind: "missing" });
    listFolderHooks.beforeList = () => {
      fs.renameSync(proj, `${proj}.old`);
      fs.mkdirSync(proj);
      fs.writeFileSync(path.join(proj, "Payroll.pdf"), "x");
    };
    const r = await listPinnedProjectFolder(pin, ".");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Payroll");
  });
  it("a swap of the subfolder between the check and the listing is refused", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pinned-listing-")));
    dirs.push(base);
    const proj = path.join(base, "proj");
    fs.mkdirSync(path.join(proj, "src"), { recursive: true });
    fs.writeFileSync(path.join(proj, "src", "a.ts"), "1");
    const [pin] = pinRoots([proj]);
    listFolderHooks.nativeRead = async () => ({ kind: "missing" });
    listFolderHooks.beforeList = () => {
      fs.renameSync(path.join(proj, "src"), path.join(proj, "src.old"));
      fs.mkdirSync(path.join(proj, "src"));
      fs.writeFileSync(path.join(proj, "src", "Secret-plan.txt"), "x");
    };
    const r = await listPinnedProjectFolder(pin, "src");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Secret-plan");
  });
  it("an unchanged subfolder and the root still list", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pinned-listing-")));
    dirs.push(base);
    const proj = path.join(base, "proj");
    fs.mkdirSync(path.join(proj, "src"), { recursive: true });
    fs.writeFileSync(path.join(proj, "src", "a.ts"), "1");
    const [pin] = pinRoots([proj]);
    const sub = await listPinnedProjectFolder(pin, "src");
    expect(sub.ok && sub.text).toContain("a.ts");
    const root = await listPinnedProjectFolder(pin, ".");
    expect(root.ok && root.text).toContain("src/");
  });
  it("a swap of the subfolder while the children's metadata is collected is refused", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pinned-device-")));
    dirs.push(base);
    const proj = path.join(base, "proj");
    fs.mkdirSync(path.join(proj, "src"), { recursive: true });
    fs.writeFileSync(path.join(proj, "src", "a.ts"), "1");
    const [pin] = pinRoots([proj]);
    listFolderHooks.nativeRead = async () => ({ kind: "missing" });
    listFolderHooks.afterNames = () => {
      fs.renameSync(path.join(proj, "src"), path.join(proj, "src.old"));
      fs.mkdirSync(path.join(proj, "src"));
      fs.writeFileSync(path.join(proj, "src", "a.ts"), "now a much longer file than before");
    };
    const r = await listPinnedProjectFolder(pin, "src");
    expect(r.ok).toBe(false);
  });
  it("a swap of the project root after the metadata is collected, before the check, is refused", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pinned-device-")));
    dirs.push(base);
    const proj = path.join(base, "proj");
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, "README.md"), "hi");
    const [pin] = pinRoots([proj]);
    listFolderHooks.nativeRead = async () => ({ kind: "missing" });
    listFolderHooks.beforeRecheck = () => {
      fs.renameSync(proj, `${proj}.old`);
      fs.mkdirSync(proj);
      fs.writeFileSync(path.join(proj, "README.md"), "other");
    };
    const r = await listPinnedProjectFolder(pin, ".");
    expect(r.ok).toBe(false);
  });
});

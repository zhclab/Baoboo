// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HeldChain, pinRoots } from "../src/core/path-identity.js";
import { listFolderHooks, listPinnedProjectFolder } from "../src/tasks/list-folder.js";

import { shortHome } from "./helpers.js";
import { onlyOn } from "./platform-skip.js";

const dirs: string[] = [];
function useLegacyListing() {
  listFolderHooks.nativeRead = async () => ({ kind: "missing" });
}
afterEach(() => {
  listFolderHooks.nativeRead = undefined;
  listFolderHooks.beforeChild = undefined;
  listFolderHooks.afterNames = undefined;
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
}, 120_000);
const mk = (): { proj: string } => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-child-metadata-")));
  dirs.push(base);
  const proj = path.join(base, "proj");
  fs.mkdirSync(path.join(proj, "src"), { recursive: true });
  return { proj };
};

describe("list_folder child reads stay anchored to the pinned folder", () => {
  it("hides children protected under the resolved folder on the JS path", async () => {
    const { proj } = mk();
    const gh = path.join(proj, "src", "gh");
    fs.mkdirSync(gh);
    fs.writeFileSync(path.join(gh, "hosts.yml"), "fixture");
    fs.writeFileSync(path.join(gh, "notes.txt"), "safe");
    fs.symlinkSync(gh, path.join(proj, "alias"), "dir");
    useLegacyListing();
    const beforeChild = vi.fn();
    listFolderHooks.beforeChild = beforeChild;
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "alias");
    expect(r.ok && r.text).toContain("notes.txt");
    expect(r.ok && r.text).not.toContain("hosts.yml");
    expect(beforeChild).not.toHaveBeenCalledWith("hosts.yml");
  });
  it("a swap injected between two child reads is refused, listing nothing", async () => {
    const { proj } = mk();
    for (const n of ["a.ts", "b.ts", "c.ts"]) fs.writeFileSync(path.join(proj, "src", n), "1");
    const [pin] = pinRoots([proj]);
    useLegacyListing();
    let calls = 0;
    listFolderHooks.beforeChild = () => {
      if (++calls !== 2) return;
      fs.renameSync(path.join(proj, "src"), path.join(proj, "src.old"));
      fs.mkdirSync(path.join(proj, "src"));
      fs.writeFileSync(path.join(proj, "src", "Secret-plan.txt"), "x");
    };
    const r = await listPinnedProjectFolder(pin, "src");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("Secret-plan");
    expect(JSON.stringify(r)).not.toContain("a.ts");
  });
  it("a symlink pointing out is listed as a link, not as the target folder", async () => {
    const { proj } = mk();
    fs.writeFileSync(path.join(proj, "src", "a.ts"), "1");
    fs.symlinkSync(os.tmpdir(), path.join(proj, "src", "out"));
    const opened = vi.spyOn(fsp, "open");
    const resolved = vi.spyOn(fsp, "realpath");
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(opened.mock.calls.some(([file]) => path.basename(String(file)) === "out")).toBe(false);
    expect(resolved.mock.calls.some(([file]) => path.basename(String(file)) === "out")).toBe(false);
    expect(r.ok && r.text).toContain("a.ts");
    expect(r.ok && r.text).toMatch(/^out {2}link$/m);
    expect(JSON.stringify(r)).not.toContain("out/");
  });
  it("a link to outside the project shows only its name, never the target's metadata", async () => {
    const { proj } = mk();
    const outside = path.join(path.dirname(proj), "outside.txt");
    fs.writeFileSync(outside, "x".repeat(4321));
    fs.symlinkSync(outside, path.join(proj, "src", "ln"));
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(r.ok && r.text).toMatch(/^ln {2}link$/m);
    expect(JSON.stringify(r)).not.toMatch(/4321|bytes/);
  });
  it("a FIFO is listed by name without hanging, and the rest of the listing is kept", async () => {
    const { proj } = mk();
    fs.writeFileSync(path.join(proj, "src", "a.ts"), "1");
    const { spawnSync } = await import("node:child_process");
    expect(spawnSync("mkfifo", [path.join(proj, "src", "pipe")]).status).toBe(0);
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(r.ok && r.text).toMatch(/^pipe {2}entry$/m);
    expect(r.ok && r.text).toContain("a.ts  file  1 bytes");
  }, 20_000);
  it("a socket (never opened) is listed by name with no metadata", async () => {
    const proj = fs.realpathSync(shortHome());
    const sock = path.join(proj, "s");
    const { createServer } = await import("node:net");
    const srv = createServer();
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(sock, resolve);
    });
    try {
      const opened = vi.spyOn(fsp, "open");
      const r = await listPinnedProjectFolder(pinRoots([proj])[0], ".");
      expect(r.ok && r.text).toMatch(/^s {2}entry$/m);
      expect(opened.mock.calls.some(([file]) => path.basename(String(file)) === "s")).toBe(false);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
  it("keeps denied children by name only while retaining readable siblings", async () => {
    const { proj } = mk();
    useLegacyListing();
    for (const name of ["metadata-denied", "open-denied", "readable"])
      fs.writeFileSync(path.join(proj, "src", name), "1");
    const lstat = fsp.lstat;
    const open = fsp.open;
    const metadata = vi
      .spyOn(fsp, "lstat")
      .mockImplementation((file, opts) =>
        path.basename(String(file)) === "metadata-denied"
          ? Promise.reject(Object.assign(new Error("metadata denied"), { code: "EACCES" }))
          : lstat(file, opts),
      );
    const descriptor = vi
      .spyOn(fsp, "open")
      .mockImplementation((file, flags, mode) =>
        path.basename(String(file)) === "open-denied"
          ? Promise.reject(Object.assign(new Error("open denied"), { code: "EPERM" }))
          : open(file, flags, mode),
      );
    try {
      const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
      expect(r.ok).toBe(true);
      expect(r.ok && r.text).toMatch(/^readable {2}file {2}1 bytes/m);
      expect(r.ok && r.text).toMatch(/^open-denied {2}entry$/m);
      expect(r.ok && r.text).toMatch(/^metadata-denied {2}entry$/m);
    } finally {
      descriptor.mockRestore();
      metadata.mockRestore();
    }
  });
  it("omits a child that really disappeared after the names were read", async () => {
    const { proj } = mk();
    useLegacyListing();
    const gone = path.join(proj, "src", "gone");
    fs.writeFileSync(gone, "1");
    fs.writeFileSync(path.join(proj, "src", "readable"), "1");
    listFolderHooks.beforeChild = (name) => {
      if (name === "gone") fs.unlinkSync(gone);
    };
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(r.ok && r.text).toMatch(/^readable {2}file {2}1 bytes/m);
    expect(r.ok && r.text).not.toContain("gone");
  });
  it("omits metadata when the opened file has multiple names", async () => {
    const { proj } = mk();
    useLegacyListing();
    fs.writeFileSync(path.join(proj, "src", "multiple-names"), "1");
    const open = fsp.open;
    vi.spyOn(fsp, "open").mockImplementation(async (file, flags, mode) => {
      const handle = await open(file, flags, mode);
      if (path.basename(String(file)) === "multiple-names") {
        const stat = handle.stat.bind(handle);
        vi.spyOn(handle, "stat").mockImplementation(async (options) =>
          Object.assign(await stat(options), { nlink: 2n }),
        );
      }
      return handle;
    });
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(r.ok && r.text).toMatch(/^multiple-names {2}entry$/m);
  });
  it("does not enumerate a directory handle on a different device from the pinned root", async () => {
    const { proj } = mk();
    fs.writeFileSync(path.join(proj, "src", "readable"), "1");
    const open = fsp.open;
    vi.spyOn(fsp, "open").mockImplementation(async (file, flags, mode) => {
      const handle = await open(file, flags, mode);
      if (String(file) === path.join(proj, "src")) {
        const stat = handle.stat.bind(handle);
        vi.spyOn(handle, "stat").mockImplementation(async (options) => {
          const st = await stat(options);
          return Object.assign(st, { dev: BigInt(st.dev) + 1n });
        });
      }
      return handle;
    });
    const names = vi.spyOn(fsp, "readdir");
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(names).not.toHaveBeenCalled();
    expect(r.ok).toBe(false);
  });
  it.skipIf(onlyOn(["darwin"], "the macOS directory fence"))(
    "withholds a macOS listing when its directory fence no longer holds",
    async () => {
      const { proj } = mk();
      fs.writeFileSync(path.join(proj, "src", "readable"), "1");
      useLegacyListing();
      let valid = true;
      const holds = HeldChain.prototype.holds;
      vi.spyOn(HeldChain.prototype, "holds").mockImplementation(function (this: HeldChain) {
        return valid && holds.call(this);
      });
      listFolderHooks.afterNames = () => {
        valid = false;
      };
      const r = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("readable");
    },
  );
  it("a normal listing and a 20,000-entry listing still work", async () => {
    const { proj } = mk();
    fs.writeFileSync(path.join(proj, "src", "a.ts"), "1");
    const small = await listPinnedProjectFolder(pinRoots([proj])[0], "src");
    expect(small.ok && small.text).toContain("a.ts");
    const big = path.join(proj, "big");
    fs.mkdirSync(big);
    for (let i = 0; i < 20000; i++) fs.writeFileSync(path.join(big, `f${i}.txt`), "");
    const r = await listPinnedProjectFolder(pinRoots([proj])[0], "big");
    expect(r.ok && r.text).toContain("Folder big: 20000 entries");
  }, 180_000);
});

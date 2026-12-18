// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadNamespaceHooks } from "../src/core/download-namespace.js";
import { FileExists, PathRefused, writeVerifiedFile } from "../src/core/path-identity.js";
import { onlyOn } from "./platform-skip.js";

const A = "1234 5678";
const DATA = Buffer.from("DOWNLOAD-BYTES");

describe("download publication", () => {
  let base: string;
  let proj: string;
  let dest: string;
  let access: Parameters<typeof writeVerifiedFile>[0];
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "b91p2-")));
    proj = path.join(base, "proj");
    fs.mkdirSync(path.join(base, "ws", A), { recursive: true });
    fs.mkdirSync(proj);
    dest = path.join(proj, "new.txt");
    access = { workspacesDir: path.join(base, "ws"), handle: A, soleAi: false, fileRoots: [proj] };
  });
  afterEach(() => {
    for (const k of Object.keys(downloadNamespaceHooks))
      delete (downloadNamespaceHooks as Record<string, unknown>)[k];
    vi.restoreAllMocks();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const save = () => writeVerifiedFile(access, dest, DATA, { exclusive: true });
  const names = () => fs.readdirSync(proj).sort();

  it("a failed clean-up after the file is published is not a failure", () => {
    downloadNamespaceHooks.beforeClean = () => {
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    const r = save();
    expect(r.size).toBe(DATA.length);
    expect(r.stagingLeftover).toMatch(/\.baoboo-download-/);
    expect(fs.readFileSync(dest)).toEqual(DATA);
    expect(save).toThrow(FileExists);
    expect(fs.readFileSync(dest)).toEqual(DATA);
  });

  it("a failed clean-up before publication empties the private file", () => {
    downloadNamespaceHooks.failPublish = "ESTALE";
    downloadNamespaceHooks.beforeClean = () => {
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    expect(save).toThrow(PathRefused);
    expect(fs.existsSync(dest)).toBe(false);
    for (const n of names()) expect(fs.statSync(path.join(proj, n)).size).toBe(0);
  });

  it("a benign change of an ancestor at the publication boundary still saves once, under the right name", () => {
    downloadNamespaceHooks.beforeLink = () => {
      fs.mkdirSync(path.join(base, "unrelated"));
    };
    expect(save().path).toBe(dest);
    expect(fs.readFileSync(dest)).toEqual(DATA);
    expect(names()).toEqual(["new.txt"]);
  });

  it("the private name replaced by another file of the same size is never published", () => {
    downloadNamespaceHooks.beforeLink = () => {
      const temp = names().find((n) => n.startsWith(".baoboo-download-"))!;
      fs.renameSync(path.join(proj, temp), path.join(proj, "moved"));
      fs.writeFileSync(path.join(proj, temp), "X".repeat(DATA.length), { mode: 0o600 });
    };
    expect(save).toThrow(/changed/);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it.skipIf(onlyOn(["linux"], "a swap timed by the Linux rename hook"))(
    "a name swapped in the instant of the link is never reported as saved, and is not deleted",
    () => {
      const real = fs.linkSync.bind(fs);
      vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
        const temp = names().find((n) => n.startsWith(".baoboo-download-"))!;
        fs.renameSync(path.join(proj, temp), path.join(proj, "moved"));
        fs.writeFileSync(path.join(proj, temp), "X".repeat(DATA.length), { mode: 0o600 });
        real(from, to);
      });
      expect(save).toThrow(/something else appeared/);
      expect(fs.readFileSync(dest, "utf8")).toBe("X".repeat(DATA.length));
    },
  );

  const failDirectoryCloses = () => {
    const close = fs.closeSync.bind(fs);
    vi.spyOn(fs, "closeSync").mockImplementation((fd) => {
      let dir = false;
      try {
        dir = fs.fstatSync(fd).isDirectory();
      } catch {
      }
      close(fd);
      if (dir) throw Object.assign(new Error("EIO"), { code: "EIO" });
    });
  };
  it("a close error after the file is published is not a failure", () => {
    failDirectoryCloses();
    expect(save().path).toBe(dest);
    vi.restoreAllMocks();
    expect(fs.readFileSync(dest)).toEqual(DATA);
    expect(names()).toEqual(["new.txt"]);
  });
  it("a close error after the no-link create is not a failure and never removes the finished file", () => {
    downloadNamespaceHooks.failPublish = "ENOLINK";
    failDirectoryCloses();
    expect(save().path).toBe(dest);
    vi.restoreAllMocks();
    expect(fs.readFileSync(dest)).toEqual(DATA);
    expect(names()).toEqual(["new.txt"]);
  });
  it("a retry after a finished save finds the file and never makes a second one", () => {
    failDirectoryCloses();
    save();
    vi.restoreAllMocks();
    expect(save).toThrow(FileExists);
    expect(names()).toEqual(["new.txt"]);
  });

  describe("a folder without hard links", () => {
    beforeEach(() => {
      downloadNamespaceHooks.failPublish = "ENOLINK";
    });
    it("still gets the file, with nothing else left in the folder", () => {
      expect(save().path).toBe(dest);
      expect(fs.readFileSync(dest)).toEqual(DATA);
      expect(names()).toEqual(["new.txt"]);
    });
    it("never replaces a file that is there, and leaves no empty file", () => {
      fs.writeFileSync(dest, "mine");
      expect(save).toThrow(FileExists);
      expect(fs.readFileSync(dest, "utf8")).toBe("mine");
      expect(names()).toEqual(["new.txt"]);
    });
    it("an ancestor change during the create leaves no empty original", () => {
      const realOpen = fs.openSync;
      let n = 0;
      vi.spyOn(fs, "openSync").mockImplementation(((
        p: fs.PathLike,
        flags: number,
        mode?: number,
      ) => {
        const fd = realOpen(p, flags, mode);
        if (String(p).endsWith("/new.txt") && flags & fs.constants.O_CREAT && n++ === 0)
          fs.mkdirSync(path.join(base, "unrelated"));
        return fd;
      }) as typeof fs.openSync);
      expect(save().path).toBe(dest);
      expect(fs.readFileSync(dest)).toEqual(DATA);
      expect(names()).toEqual(["new.txt"]);
    });
    it("a failure while copying removes only the file this call made", () => {
      const sync = fs.fsyncSync;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        sync(fd);
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      });
      expect(save).toThrow();
      expect(names()).toEqual([]);
    });
  });

  it.each([
    ["EHELPER", /system tool/],
    ["ENOTSUP", /choose another folder/],
    ["ESTALE", /folder changed/],
  ])("%s is told apart in the message", (code, re) => {
    downloadNamespaceHooks.failPublish = code;
    expect(save).toThrow(re);
    expect(fs.existsSync(dest)).toBe(false);
  });
});

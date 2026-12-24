// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadNamespaceHooks } from "../src/core/download-namespace.js";
import { PathRefused, writeVerifiedFile } from "../src/core/path-identity.js";
import { onlyOn } from "./platform-skip.js";

const A = "1234 5678";
const DATA = Buffer.from("DOWNLOAD-BYTES");

describe("download ownership", () => {
  let base: string;
  let proj: string;
  let dest: string;
  let access: Parameters<typeof writeVerifiedFile>[0];
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "b91p3-")));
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
  const eio = () => Object.assign(new Error("EIO"), { code: "EIO" });

  it.skipIf(onlyOn(["linux"], "a move timed by the Linux rename hook"))(
    "a different file moved to the final name after publication is left alone",
    () => {
      downloadNamespaceHooks.afterLink = () => {
        fs.renameSync(dest, path.join(proj, "mine-moved"));
        fs.writeFileSync(dest, "SOMEONE-ELSE");
      };
      expect(save).toThrow(/left untouched/);
      expect(fs.readFileSync(dest, "utf8")).toBe("SOMEONE-ELSE");
    },
  );

  it("the publication code never removes an entry by name it did not prove", () => {
    const src = fs.readFileSync(
      path.join(import.meta.dirname, "../src/core/download-namespace.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/unlink\(\$target\)/);
    expect(src).not.toMatch(/unlinkSync\(target\)/);
  });

  it("a reopened private file that is another inode is never truncated, even when clean-up fails", () => {
    downloadNamespaceHooks.afterCreate = (n) => {
      const t = path.join(n.dir, n.temp);
      fs.renameSync(t, path.join(proj, "original-moved"));
      fs.writeFileSync(t, "PRECIOUS-OTHER-FILE", { mode: 0o600 });
    };
    downloadNamespaceHooks.beforeClean = () => {
      throw eio();
    };
    expect(save).toThrow(PathRefused);
    const decoy = names().find((n) => n.startsWith(".baoboo-download-"))!;
    expect(fs.readFileSync(path.join(proj, decoy), "utf8")).toBe("PRECIOUS-OTHER-FILE");
    expect(fs.existsSync(dest)).toBe(false);
  });

  it.each(["close"])("a %s error after the file is published does not fail the save", () => {
    let synced: number | undefined;
    const fsync = fs.fsyncSync;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      synced = fd;
      fsync(fd);
    });
    const close = fs.closeSync;
    vi.spyOn(fs, "closeSync").mockImplementation((fd) => {
      close(fd);
      if (fd === synced) throw eio();
    });
    expect(save().size).toBe(DATA.length);
    expect(fs.readFileSync(dest)).toEqual(DATA);
  });

  it.skipIf(onlyOn(["darwin"], "the macOS quarantine helper"))(
    "a helper that fails to run is not called missing",
    () => {
      downloadNamespaceHooks.spawnError = "EAGAIN";
      expect(save).toThrow(/could not run a system tool/);
      downloadNamespaceHooks.spawnError = "ENOENT";
      expect(save).toThrow(/is missing/);
    },
  );

  describe("a folder without hard links", () => {
    beforeEach(() => {
      downloadNamespaceHooks.failPublish = "ENOLINK";
    });
    const failNthFsync = (n: number) => {
      const real = fs.fsyncSync;
      let calls = 0;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        real(fd);
        if (++calls === n) throw eio();
      });
    };
    const afterNthFsync = (n: number, then: () => void) => {
      const real = fs.fsyncSync;
      let calls = 0;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        real(fd);
        if (++calls === n) then();
      });
    };

    it("a failure while the fallback itself copies leaves nothing behind", () => {
      failNthFsync(2);
      expect(save).toThrow();
      expect(names()).toEqual([]);
    });

    it("a different file at the final name is never reported as saved nor removed", () => {
      afterNthFsync(2, () => {
        fs.renameSync(dest, path.join(proj, "moved"));
        fs.writeFileSync(dest, "SOMEONE-ELSE");
      });
      expect(save).toThrow(PathRefused);
      expect(fs.readFileSync(dest, "utf8")).toBe("SOMEONE-ELSE");
    });

    it("a missing final name is never reported as saved", () => {
      afterNthFsync(2, () => fs.unlinkSync(dest));
      expect(save).toThrow(PathRefused);
      expect(fs.existsSync(dest)).toBe(false);
    });

    it("an unfinished file that cannot be removed is emptied and the failure says so", () => {
      failNthFsync(2);
      const unlink = fs.unlinkSync;
      vi.spyOn(fs, "unlinkSync").mockImplementation((p) => {
        if (String(p).endsWith("/new.txt")) return;
        unlink(p);
      });
      expect(save).toThrow(/could not remove the unfinished file/);
      expect(fs.statSync(dest).size).toBe(0);
    });

    it("a close error after the fallback saved does not fail the save", () => {
      let synced: number | undefined;
      const fsync = fs.fsyncSync;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
        synced = fd;
        fsync(fd);
      });
      const close = fs.closeSync;
      vi.spyOn(fs, "closeSync").mockImplementation((fd) => {
        close(fd);
        if (fd === synced) throw eio();
      });
      expect(save().size).toBe(DATA.length);
      expect(fs.readFileSync(dest)).toEqual(DATA);
    });
  });
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { notOn } from "./platform-skip.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preAllowSetupTools, removePreAllowedTools } from "../src/commands/preallow.js";
import { replaceFile } from "../src/core/replace-file.js";

const dirs: string[] = [];
const scratch = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-rf-")));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});
const modeOf = (f: string) => fs.statSync(f).mode & 0o777;

describe.skipIf(notOn(["win32"], "POSIX file modes and links"))(
  "a replaced file keeps its mode and no link is followed",
  () => {
    it("pre-allow keeps a 0600 settings file at 0600, on the way in and out", () => {
      const home = scratch();
      const f = path.join(scratch(), "settings.json");
      fs.writeFileSync(f, JSON.stringify({ env: { ANTHROPIC_API_KEY: "sk-ant-xxx" } }), {
        mode: 0o600,
      });
      fs.chmodSync(f, 0o600);
      const old = process.umask(0o022);
      try {
        expect(preAllowSetupTools(home, f)).toBe("added");
        expect(modeOf(f)).toBe(0o600);
        removePreAllowedTools(home);
        expect(modeOf(f)).toBe(0o600);
      } finally {
        process.umask(old);
      }
      expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual({
        env: { ANTHROPIC_API_KEY: "sk-ant-xxx" },
      });
      expect(fs.readdirSync(path.dirname(f))).toEqual(["settings.json"]);
    });

    it("a link at the old guessable temp name is not written through", () => {
      const home = scratch();
      const f = path.join(scratch(), "settings.json");
      fs.writeFileSync(f, "{}");
      const victim = path.join(scratch(), "elsewhere.txt");
      fs.writeFileSync(victim, "keep");
      fs.symlinkSync(victim, `${f}.baoboo-${process.pid}.tmp`);
      expect(preAllowSetupTools(home, f)).toBe("added");
      expect(fs.readFileSync(victim, "utf8")).toBe("keep");
      expect(JSON.parse(fs.readFileSync(f, "utf8")).permissions.allow.length).toBeGreaterThan(0);
    });

    it("even a link at the very temp name chosen is refused, and the file is left as it was", () => {
      const dir = scratch();
      const f = path.join(dir, "config.json");
      fs.writeFileSync(f, "old", { mode: 0o640 });
      fs.chmodSync(f, 0o640);
      const victim = path.join(scratch(), "elsewhere.txt");
      fs.writeFileSync(victim, "keep");
      const fixed = Buffer.from("0011223344556677", "hex");
      vi.spyOn(crypto, "randomBytes").mockImplementation((() => fixed) as never);
      fs.symlinkSync(victim, `${f}.baoboo-0011223344556677.tmp`);
      expect(() => replaceFile(f, "new")).toThrow(/EEXIST/);
      expect(fs.readFileSync(victim, "utf8")).toBe("keep");
      expect(fs.readFileSync(f, "utf8")).toBe("old");
      vi.restoreAllMocks();
      replaceFile(f, "new");
      expect(fs.readFileSync(f, "utf8")).toBe("new");
      expect(modeOf(f)).toBe(0o640);
    });

    it("a new file is 0600", () => {
      const f = path.join(scratch(), "new.json");
      replaceFile(f, "{}");
      expect(modeOf(f)).toBe(0o600);
    });

    it("sweep: no writer of a host's file makes its own temp any more", () => {
      const src = path.join(import.meta.dirname, "../src");
      for (const rel of [
        "commands/preallow.ts",
        "adapters/connect.ts",
        "adapters/host-locations.ts",
      ]) {
        const text = fs.readFileSync(path.join(src, rel), "utf8");
        expect([rel, /\.tmp`/.test(text)]).toEqual([rel, false]);
        expect([rel, /\b(replaceFile|updateFile)(<[^(]*>)?\(/.test(text)]).toEqual([rel, true]);
      }
    });
  },
);

describe("updateFile keeps the promises", () => {
  it("keeps the mode, follows no link at the temp name", async () => {
    const { updateFile } = await import("../src/core/replace-file.js");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-"));
    const f = path.join(d, "settings.json");
    fs.writeFileSync(f, "{}");
    fs.chmodSync(f, 0o600);
    updateFile(f, () => ({ next: '{"a":1}', result: null }));
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    updateFile(path.join(d, "new.json"), () => ({ next: "{}", result: null }), { newMode: 0o644 });
    expect(fs.statSync(path.join(d, "new.json")).mode & 0o777).toBe(0o644);
    expect(fs.readdirSync(d).sort()).toEqual(["new.json", "settings.json"]);
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe("review: an old lock is taken over by one program only", () => {
  const old = (f: string) => {
    fs.writeFileSync(f, "dead");
    const t = new Date(Date.now() - 60_000);
    fs.utimesSync(f, t, t);
  };
  it("a lock left by a program that died is taken over", async () => {
    const { updateFile } = await import("../src/core/replace-file.js");
    const f = path.join(scratch(), "c.json");
    old(`${f}.baoboo-lock`);
    updateFile(f, () => ({ next: "{}", result: null }));
    expect(fs.readFileSync(f, "utf8")).toBe("{}");
    expect(fs.existsSync(`${f}.baoboo-lock`)).toBe(false);
  });
  it("another program took it over first: its fresh lock holds, nothing is written, and its lock is left in place", async () => {
    const { updateFile, setBeforeTakeoverForTest } = await import("../src/core/replace-file.js");
    const f = path.join(scratch(), "c.json");
    const lock = `${f}.baoboo-lock`;
    old(lock);
    setBeforeTakeoverForTest((l) => {
      fs.rmSync(l, { force: true });
      fs.writeFileSync(l, "other");
      setBeforeTakeoverForTest(undefined);
    });
    try {
      expect(() => updateFile(f, () => ({ next: "{}", result: null }))).toThrow(
        /Another Baoboo step/,
      );
    } finally {
      setBeforeTakeoverForTest(undefined);
    }
    expect(fs.existsSync(f)).toBe(false);
    expect(fs.readFileSync(lock, "utf8")).toBe("other");
    expect(fs.readdirSync(path.dirname(f))).toEqual(["c.json.baoboo-lock"]);
  }, 15_000);
});

describe("a lock is released only by the program that holds it", () => {
  it("a lock another program put in place meanwhile is left where it is", async () => {
    const { updateFile } = await import("../src/core/replace-file.js");
    const f = path.join(scratch(), "c.json");
    const lock = `${f}.baoboo-lock`;
    updateFile(f, () => {
      fs.rmSync(lock, { force: true });
      fs.writeFileSync(lock, "other");
      return { next: "{}", result: null };
    });
    expect(fs.readFileSync(f, "utf8")).toBe("{}");
    expect(fs.readFileSync(lock, "utf8")).toBe("other");
  });
});

describe("the put-back never replaces a file", () => {
  it("when the name is taken in the window after the check, the newer file stays and the recovery file is kept and named", async () => {
    const { setAfterAsideForTest, setBeforeCommitForTest, updateFile } =
      await import("../src/core/replace-file.js");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-put-back-"));
    const f = path.join(d, "x.md");
    fs.writeFileSync(f, "one\n");
    setBeforeCommitForTest((file) => {
      if (file === f) fs.appendFileSync(f, "owner edit\n");
    });
    setAfterAsideForTest((file) => fs.writeFileSync(file, "a newer file\n"));
    const link = vi.spyOn(fs, "linkSync").mockImplementation(() => {
      throw Object.assign(new Error("no links"), { code: "EPERM" });
    });
    const exists = vi.spyOn(fs, "existsSync").mockReturnValue(false);
    let msg = "";
    try {
      updateFile(f, () => ({ next: undefined, result: 1, remove: true as const }));
    } catch (e) {
      msg = (e as Error).message;
    } finally {
      link.mockRestore();
      exists.mockRestore();
      setAfterAsideForTest(undefined);
      setBeforeCommitForTest(undefined);
    }
    const m = /saved as (\S+\.del)\./.exec(msg);
    expect(m, msg).toBeTruthy();
    expect(fs.readFileSync(m![1]!, "utf8")).toBe("one\nowner edit\n");
    expect(fs.readFileSync(f, "utf8")).toBe("a newer file\n");
    fs.rmSync(d, { recursive: true, force: true });
  });
});

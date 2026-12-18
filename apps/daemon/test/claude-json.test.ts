// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getApp } from "../src/adapters/apps/index.js";
import { plan, removeEntry, writeEntry } from "../src/adapters/connect.js";
import { updateFile } from "../src/core/replace-file.js";

let home: string;
let file: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-"));
  file = path.join(home, ".claude.json");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const CMD = {
  command: "/usr/local/bin/node",
  args: ["/opt/baoboo/bin/baoboo.mjs", "mcp"],
  env: {},
};
const app = getApp("claude-code")!;
const entry = plan(app, { mode: "stdio", cmd: CMD, url: "", token: "" }).entry!;

function claudeCodeWritesOnce(key: string): void {
  const real = fs.fsyncSync;
  let done = false;
  vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
    real(fd);
    if (done) return;
    done = true;
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    j[key] = "written by Claude Code meanwhile";
    fs.writeFileSync(file, JSON.stringify(j));
  });
}

describe("~/.claude.json read-modify-write", () => {
  it("adding the Baoboo entry keeps a key Claude Code wrote meanwhile", () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ numStartups: 3, mcpServers: { other: { command: "o" } } }),
    );
    claudeCodeWritesOnce("tipsHistory");
    const r = writeEntry(app.config!, entry, { home });
    expect(r.changed).toBe(true);
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(j.tipsHistory).toBe("written by Claude Code meanwhile");
    expect(j.numStartups).toBe(3);
    expect(j.mcpServers.other).toEqual({ command: "o" });
    expect(j.mcpServers.baoboo).toBeDefined();
    expect(r.verified).toBe(true);
  });

  it("removing the Baoboo entry keeps a key Claude Code wrote meanwhile", () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ mcpServers: { baoboo: entry, other: { command: "o" } } }),
    );
    claudeCodeWritesOnce("lastProject");
    const r = removeEntry(app.config!, { home });
    expect(r.changed).toBe(true);
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(j.lastProject).toBe("written by Claude Code meanwhile");
    expect(j.mcpServers.baoboo).toBeUndefined();
    expect(j.mcpServers.other).toEqual({ command: "o" });
  });

  it("a file that never stops changing is left alone with a plain sentence", () => {
    fs.writeFileSync(file, "{}");
    let n = 0;
    const real = fs.fsyncSync;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
      real(fd);
      fs.writeFileSync(file, JSON.stringify({ n: ++n }));
    });
    expect(() => writeEntry(app.config!, entry, { home })).toThrow(
      /kept changing.*nothing was written/,
    );
    expect(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers).toBeUndefined();
    expect(
      fs.readdirSync(home).filter((f) => f.endsWith(".tmp") || f.endsWith(".baoboo-lock")),
    ).toEqual([]);
  });

  it("two Baoboo writers never interleave: a held lock is waited for, a dead one's lock is taken over", () => {
    fs.writeFileSync(file, "{}");
    const lock = `${file}.baoboo-lock`;
    fs.writeFileSync(lock, "1");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    updateFile(file, (cur) => ({
      next: JSON.stringify({ ...JSON.parse(cur!), a: 1 }),
      result: null,
    }));
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ a: 1 });
    expect(fs.existsSync(lock)).toBe(false);
    expect(() =>
      updateFile(file, () => {
        updateFile(file, () => ({ next: "{}", result: null }));
        return { next: undefined, result: null };
      }),
    ).toThrow(/Another Baoboo step is changing/);
  }, 15_000);

  it("keeps the file's mode", () => {
    fs.writeFileSync(file, "{}", { mode: 0o600 });
    fs.chmodSync(file, 0o640);
    writeEntry(app.config!, entry, { home });
    expect(fs.statSync(file).mode & 0o777).toBe(0o640);
  });
});

describe("sweep: the other files Claude Code writes too", () => {
  function writesOnce(target: string, key: string): void {
    const real = fs.fsyncSync;
    let done = false;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
      real(fd);
      if (done) return;
      done = true;
      const j = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, "utf8")) : {};
      j.permissions = { ...(j.permissions ?? {}), allow: [...(j.permissions?.allow ?? []), key] };
      fs.writeFileSync(target, JSON.stringify(j));
    });
  }

  it("the shared session's .claude/settings.local.json keeps a rule Claude Code added meanwhile", async () => {
    const { writeReplyRules, removeReplyRules } = await import("../src/session-bind/effects.js");
    const f = path.join(home, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ permissions: { allow: ["Bash(ls)"] } }));
    writesOnce(f, "Bash(npm test)");
    const r = writeReplyRules(home, "claude-code")!;
    let allow = JSON.parse(fs.readFileSync(f, "utf8")).permissions.allow as string[];
    expect(allow).toContain("Bash(npm test)");
    expect(allow).toContain("Bash(ls)");
    expect(allow).toContain("mcp__baoboo__im_send_message");
    vi.restoreAllMocks();
    writesOnce(f, "Bash(git status)");
    removeReplyRules(r);
    allow = JSON.parse(fs.readFileSync(f, "utf8")).permissions.allow as string[];
    expect(allow).toEqual(
      expect.arrayContaining(["Bash(ls)", "Bash(npm test)", "Bash(git status)"]),
    );
    expect(allow).not.toContain("mcp__baoboo__im_send_message");
  });

  it("the instruction block keeps a line the owner wrote meanwhile", async () => {
    const { writeInstructionBlock, removeInstructionBlock } =
      await import("../src/session-bind/effects.js");
    const f = path.join(home, "CLAUDE.md");
    fs.writeFileSync(f, "# mine\n");
    const real = fs.fsyncSync;
    let done = false;
    vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
      real(fd);
      if (!done) {
        done = true;
        fs.appendFileSync(f, "a line the owner wrote meanwhile\n");
      }
    });
    const r = writeInstructionBlock(home, "CLAUDE.md", "Bao", "discuss" as never);
    expect(fs.readFileSync(f, "utf8")).toContain("a line the owner wrote meanwhile");
    vi.restoreAllMocks();
    removeInstructionBlock(r);
    expect(fs.readFileSync(f, "utf8")).toBe("# mine\na line the owner wrote meanwhile\n");
  });
});

describe("sweep: ~/.claude/settings.json (setup's pre-allowed tools)", () => {
  it("keeps a rule Claude Code added meanwhile, on add and on remove", async () => {
    const { preAllowSetupTools, removePreAllowedTools } =
      await import("../src/commands/preallow.js");
    const bh = path.join(home, ".baoboo");
    const f = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ model: "x" }));
    const add = (rule: string): void => {
      const real = fs.fsyncSync;
      let done = false;
      vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
        real(fd);
        if (done) return;
        done = true;
        const j = JSON.parse(fs.readFileSync(f, "utf8"));
        j.permissions = {
          ...(j.permissions ?? {}),
          allow: [...(j.permissions?.allow ?? []), rule],
        };
        fs.writeFileSync(f, JSON.stringify(j));
      });
    };
    add("Bash(make)");
    expect(preAllowSetupTools(bh, f)).toBe("added");
    let j = JSON.parse(fs.readFileSync(f, "utf8"));
    expect(j.model).toBe("x");
    expect(j.permissions.allow).toContain("Bash(make)");
    vi.restoreAllMocks();
    add("Bash(cargo)");
    removePreAllowedTools(bh);
    j = JSON.parse(fs.readFileSync(f, "utf8"));
    expect(j.permissions.allow).toEqual(["Bash(make)", "Bash(cargo)"]);
  });
});

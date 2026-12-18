// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPS, getApp } from "../src/adapters/apps/index.js";
import {
  BACKUP_KEEP,
  listBackups,
  plan,
  removeEntry,
  surplusBackups,
  targetPath,
  writeEntry,
} from "../src/adapters/connect.js";
import { backedUpFiles, backupChecks, cleanBackups } from "../src/commands/doctor-hosts.js";

let home: string;
beforeEach(() => void (home = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-backups-"))));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const cmd = (agentDir: string) => ({
  command: "/usr/local/bin/node",
  args: ["/opt/baoboo/bin/baoboo.mjs", "mcp"],
  env: { BAOBOO_HOME: agentDir },
});
const write = (id: string, agentDir: string) => {
  const app = getApp(id)!;
  const p = plan(app, { mode: "stdio", cmd: cmd(agentDir) });
  return writeEntry(app.config!, p.entry!, { home });
};
const fileOf = (id: string) => targetPath(getApp(id)!.config!, home);
const seed = (id: string, text: string) => {
  const f = fileOf(id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
const pile = (f: string, n: number) => {
  for (let i = 0; i < n; i++) {
    const t = `20261113${String(10000 + i).padStart(6, "0")}`;
    fs.writeFileSync(`${f}.baoboo-backup-${t}`, `old ${i}\n`);
  }
};

describe.each(["codex", "claude-code", "cursor", "claude-desktop"])(
  "backups of %s's settings",
  (id) => {
    it("a run that changes nothing writes nothing, not even a backup", () => {
      const f = seed(id, id === "codex" ? 'model = "x"\n' : "{}\n");
      expect(write(id, "/a").changed).toBe(true);
      expect(listBackups(f)).toHaveLength(1);
      const mtime = fs.statSync(f).mtimeMs;
      for (let i = 0; i < 5; i++) expect(write(id, "/a").changed).toBe(false);
      expect(listBackups(f)).toHaveLength(1);
      expect(fs.statSync(f).mtimeMs).toBe(mtime);
    });

    it("a backup only when the content differs from the newest backup; the oldest and the newest 3 kept in steady state", () => {
      const f = seed(id, id === "codex" ? 'model = "x"\n' : "{}\n");
      for (let i = 0; i < 20; i++) write(id, i % 2 ? "/a" : "/b");
      const kept = listBackups(f);
      expect(kept).toHaveLength(BACKUP_KEEP + 1);
      expect(fs.readFileSync(kept[0]!, "utf8")).toBe(id === "codex" ? 'model = "x"\n' : "{}\n");
      expect(fs.readFileSync(kept[kept.length - 1]!, "utf8")).toContain("/b");
    });

    it("removing the entry backs up once; removing again writes nothing", () => {
      const f = seed(id, id === "codex" ? 'model = "x"\n' : "{}\n");
      write(id, "/a");
      const before = listBackups(f).length;
      expect(removeEntry(getApp(id)!.config!, { home }).changed).toBe(true);
      expect(listBackups(f).length).toBe(Math.min(before + 1, BACKUP_KEEP + 1));
      expect(removeEntry(getApp(id)!.config!, { home }).changed).toBe(false);
    });
  },
);

describe("an existing pile is the owner's to remove", () => {
  it("the writer never deletes a pile from before the rule; doctor reports it with count and size", () => {
    const f = seed("codex", 'model = "x"\n');
    pile(f, 40);
    write("codex", "/a");
    expect(listBackups(f)).toHaveLength(41);
    const [c] = backupChecks([f]);
    expect(c!.title).toBe(`37 old Baoboo backups of ${f} (1 KB)`);
    expect(c!.fix).toBe("baoboo doctor --clean-backups");
    expect(surplusBackups(f).files).toHaveLength(37);
    expect(surplusBackups(f).files[0]).toBe(listBackups(f)[1]);
  });

  it("--clean-backups keeps the oldest and the newest 3 of each file and touches nothing that is not a Baoboo backup name", () => {
    const f = seed("codex", 'model = "x"\n');
    const g = seed("claude-code", "{}\n");
    pile(f, 10);
    pile(g, 5);
    const strangers = [
      `${f}.bak`,
      `${f}.baoboo-backup-notatime`,
      `${f}.baoboo-backup-20261113010000.tmp`,
    ];
    for (const s of strangers) fs.writeFileSync(s, "keep me");
    const lines: string[] = [];
    expect(cleanBackups([f, g], (l) => lines.push(l))).toBe(7);
    expect(listBackups(f).map((p) => path.basename(p))).toEqual([
      "config.toml.baoboo-backup-20261113010000",
      "config.toml.baoboo-backup-20261113010007",
      "config.toml.baoboo-backup-20261113010008",
      "config.toml.baoboo-backup-20261113010009",
    ]);
    expect(listBackups(g)).toHaveLength(4);
    for (const s of strangers) expect(fs.existsSync(s), s).toBe(true);
    expect(lines[0]).toMatch(/^Removed 7 old Baoboo backups/);
    expect(backupChecks([f, g])).toEqual([]);
  });

  it("doctor sweeps every app's settings file Baoboo may edit", () => {
    const files = backedUpFiles(home);
    for (const a of APPS) if (a.config) expect(files).toContain(targetPath(a.config, home));
    expect(files).toContain(path.join(home, ".claude.json"));
    expect(files).toContain(path.join(home, ".codex", "config.toml"));
  });
});

describe("a folder that cannot be read is not 'no old backups'", () => {
  it("says it could not check, and does not claim there was nothing to remove", () => {
    const notADir = path.join(home, "plain-file");
    fs.writeFileSync(notADir, "x");
    const lines: string[] = [];
    expect(cleanBackups([path.join(notADir, "config.toml")], (l) => lines.push(l))).toBe(0);
    const t = lines.join("\n");
    expect(t).toContain("couldn't check");
    expect(t).toContain("No old Baoboo backups were removed.");
    expect(t).not.toContain("No old Baoboo backups to remove.");
  });
});

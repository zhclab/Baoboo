// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { deniedByAskRules } from "./ask-rule-match.js";
import {
  ASK_DENY_READS,
  SECRET_FILE_READ_DENIES,
  SECRET_FILE_RE,
} from "../src/session-bind/secret-files.js";
import { SECRET_FILE_NAMES } from "../src/session-bind/guard.js";
import { CODEX_SECRET_FILE, codexSecretFiles } from "../src/tasks/codex-task.js";
import { folderSecrets } from "../src/tasks/hermes-task.js";
import { withholdSecrets } from "../src/tasks/sandbox-copy.js";
import { agyAskSettings, agySecretFiles } from "../src/tasks/agy-task.js";

const NEW_NAMES = [
  "prod.env",
  "app.env",
  "cfg/staging.env",
  "env.production",
  "env.local",
  ".yarnrc",
  "pip.conf",
  "home/.condarc",
  "app/wp-config.php",
  "config/database.yml",
  "config/database.yaml",
  "appsettings.Production.json",
  "android/local.properties",
  "data/app.sqlite",
  "data/app.sqlite3",
  "db/cookies.db",
  "secrets/key.gpg",
  "keys/private.asc",
  "home/.bash_history",
  ".zsh_history",
  ".psql_history",
  ".mysql_history",
  ".python_history",
  ".bundle/config",
  "vendor/.bundle/config",
  "prod.env.example",
];

const STILL_READABLE = [
  "src/env.ts",
  "src/env.d.ts",
  "env.mjs",
  "src/env.js",
  "lib/env.py",
  "config/database.yml.example",
  "wp-config.php.sample",
  "config/database.yml.template",
  "src/db.ts",
  "notes/database.md",
  "config/database.ts",
  "notes.asc.md",
  ".bundle/README",
  "src/config",
  "history.md",
];

describe("the new secret names are denied by every adapter", () => {
  it.each(NEW_NAMES)("denied: %s", (p) => {
    expect(deniedByAskRules(p), `Claude Ask rules: ${p}`).toBe(true);
    expect(SECRET_FILE_RE.test(p), `shared list: ${p}`).toBe(true);
    expect(SECRET_FILE_NAMES.test(p), `outbound guard: ${p}`).toBe(true);
    expect(CODEX_SECRET_FILE.test(p), `Codex: ${p}`).toBe(true);
  });
  it.each(STILL_READABLE)("still readable: %s", (p) => {
    expect(deniedByAskRules(p), p).toBe(false);
    expect(SECRET_FILE_RE.test(p), p).toBe(false);
  });
  it("the Claude rule lists carry the new rules (Ask and a friend's headless run)", () => {
    for (const r of [
      "Read(**/*.env)",
      "Read(**/database.yml)",
      "Read(**/*.sqlite)",
      "Read(**/.bundle/config)",
    ]) {
      expect(ASK_DENY_READS).toContain(r);
      expect(SECRET_FILE_READ_DENIES).toContain(r);
    }
  });
});

describe("walkers find the new names in a real folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "secret-names-"));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "p");
  const files = [...NEW_NAMES, ...STILL_READABLE.filter((p) => p !== "src/config")];
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), "x\n");
  }
  const want = [...NEW_NAMES].sort();

  it("Codex and agy: codexSecretFiles names every new file (and agy's settings deny them)", () => {
    const got = codexSecretFiles(project);
    expect(got).toBeDefined();
    const rel = (got ?? [])
      .map((p) => (path.isAbsolute(p) ? path.relative(project, p) : p).split(path.sep).join("/"))
      .sort();
    expect(rel).toEqual(want);
    const agy = agyAskSettings({ secretFiles: agySecretFiles(project) ?? [] });
    expect(agy).toContain("prod.env");
    expect(agy).toContain("database.yml");
  });
  it("Hermes: folderSecrets names every new file", () => {
    const rel = folderSecrets(project, []).map((p) =>
      path.relative(project, p).split(path.sep).join("/"),
    );
    expect(rel.sort()).toEqual(want);
  });
  it("Sandbox copy: withholdSecrets removes every new file and keeps the readable ones", () => {
    const work = path.join(root, "copy");
    fs.cpSync(project, work, { recursive: true });
    expect(withholdSecrets(work)).toEqual(want);
    for (const f of STILL_READABLE.filter((p) => p !== "src/config"))
      expect(fs.existsSync(path.join(work, f)), f).toBe(true);
  });
});

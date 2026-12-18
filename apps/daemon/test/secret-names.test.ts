// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { deniedByAskRules } from "./ask-rule-match.js";
import {
  ASK_DENY_READS,
  ASK_SECRET_PATH_RE,
  SECRET_FILE_READ_DENIES,
  SECRET_FILE_RE,
} from "../src/session-bind/secret-files.js";
import { SECRET_FILE_NAMES } from "../src/session-bind/guard.js";
import { CODEX_SECRET_FILE, codexSecretFiles } from "../src/tasks/codex-task.js";
import { folderSecrets } from "../src/tasks/hermes-task.js";
import { withholdSecrets } from "../src/tasks/sandbox-copy.js";

const DENIED = [
  "token.json",
  "auth/token.json",
  "tokens.json",
  "gmail.token",
  ".token",
  "cfg/.token",
  "serviceAccountKey.json",
  "keys/serviceAccountKey.json",
  "service_account.json",
  "service_account_prod.json",
  "service-account.json",
  "service-account-prod.yaml",
  "local.settings.json",
  "func/local.settings.json",
  "secret.json",
  "secret.yml",
  "secret.yaml",
  "k8s/secret.yml",
  "secret.toml",
  "secret.txt",
  "secret.env",
  "src/main/resources/application-prod.yml",
  "application-dev.yaml",
  "application-prod.properties",
  "appsettings.json",
  "web/appsettings.json",
  "TOKEN.JSON",
  "Application-Prod.YML",
];
const STILL_READABLE = [
  "token.ts",
  "src/token.js",
  "tokenizer.json",
  "src/secret.ts",
  "secret.py",
  "secret.md",
  "application.yml",
  "application.properties",
  "application-form.ts",
  "application-prod.yml.example",
  "token.json.sample",
  "local.settings.json.example",
  "appsettings.json.template",
  "service_account.ts",
  "notes/tokens.md",
];

describe("every credential name is denied everywhere", () => {
  it.each(DENIED)("denied: %s", (p) => {
    expect(deniedByAskRules(p), `Claude Ask rules: ${p}`).toBe(true);
    expect(SECRET_FILE_RE.test(p), `shared list: ${p}`).toBe(true);
    expect(ASK_SECRET_PATH_RE.test(p), `others' file guard: ${p}`).toBe(true);
    expect(SECRET_FILE_NAMES.test(p), `outbound guard: ${p}`).toBe(true);
    expect(CODEX_SECRET_FILE.test(p), `Codex: ${p}`).toBe(true);
  });
  it.each(STILL_READABLE)("still readable: %s", (p) => {
    expect(deniedByAskRules(p), p).toBe(false);
    expect(SECRET_FILE_RE.test(p), p).toBe(false);
  });
  it("the rule lists carry the rules", () => {
    for (const r of ["Read(**/token.json)", "Read(**/*.token)", "Read(**/appsettings.json)"]) {
      expect(ASK_DENY_READS).toContain(r);
      expect(SECRET_FILE_READ_DENIES).toContain(r);
    }
  });
});

describe("walkers find the names in a real folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "secret-file-names-"));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "p");
  const names = DENIED.filter(
    (p) =>
      p === p.toLowerCase() ||
      p === "serviceAccountKey.json" ||
      p === "keys/serviceAccountKey.json",
  );
  for (const f of [...names, ...STILL_READABLE]) {
    fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
    fs.writeFileSync(path.join(project, f), "x\n");
  }
  const want = [...names].sort();
  it("Codex, Hermes and the Sandbox copy name every one and keep the readable files", () => {
    const rel = (ps: readonly string[] | undefined) =>
      (ps ?? [])
        .map((p) => (path.isAbsolute(p) ? path.relative(project, p) : p).split(path.sep).join("/"))
        .sort();
    expect(rel(codexSecretFiles(project))).toEqual(want);
    expect(rel(folderSecrets(project, []))).toEqual(want);
    const work = path.join(root, "copy");
    fs.cpSync(project, work, { recursive: true });
    expect(withholdSecrets(work)).toEqual(want);
    for (const f of STILL_READABLE) expect(fs.existsSync(path.join(work, f)), f).toBe(true);
  });
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { deniedByAskRules } from "./ask-rule-match.js";
import { SECRET_FILE_RE } from "../src/session-bind/secret-files.js";
import { CODEX_SECRET_FILE } from "../src/tasks/codex-task.js";

const denied = deniedByAskRules;

const SHAPES: Array<[string, string]> = [
  ["*.pem", "certs/server.pem"],
  ["*.key", "tls/private.key"],
  ["*.p12", "apple/dist.p12"],
  ["id_* (OpenSSH key types)", "keys/id_ed25519"],
  ["id_* (OpenSSH key types)", "keys/id_rsa"],
  ["id_* (OpenSSH key types)", "keys/id_ecdsa_sk"],
  ["id_* (OpenSSH key types)", "keys/id_xmss"],
  ["id_* (OpenSSH key types)", "keys/id_ed25519.pub"],
  ["credentials*", "credentials"],
  ["credentials*", "aws/credentials.csv"],
  ["credentials*", "credentials.yml"],
  ["credentials*", "credentials.json"],
  ["credentials*", "credentials-prod.json"],
  ["credentials*", "admin_accessKeys.csv"],
  ["secrets.*", "secrets.json"],
  ["secrets.*", "secrets.yaml"],
  ["secrets.*", "secrets.env"],
  ["secrets.*", "secrets.ini"],
  ["secrets.*", "secrets.prod.json"],
  ["*.keystore", "android/release.keystore"],
  [".npmrc", ".npmrc"],
  [".netrc", "home/.netrc"],
  [".pgpass", ".pgpass"],
  ["config/*credentials*", "config/credentials.yml.enc"],
  ["config/*credentials*", "config/aws_credentials.json"],
  ["config/*credentials*", "config/credentials/production.yml.enc"],
  ["config/*credentials*", "config/credentials/production.key"],
];

const ORDINARY = [
  "src/auth/credentials.ts",
  "lib/secrets.py",
  "src/secrets.ts",
  "src/id_map.ts",
  "src/id_utils.py",
  "src/keys.ts",
  "src/keyboard.tsx",
  "config/credentials.ts",
  "config/db.ts",
  "config/index.js",
  "guides/credentials.md",
  "README.md",
  "index.js",
  "src/identity.ts",
  "package.json",
  "notes.md",
];

describe("secret-file shapes are denied by rule", () => {
  it.each(SHAPES)("%s: %s", (_shape, p) => {
    expect(denied(p), p).toBe(true);
    expect(SECRET_FILE_RE.test(p), p).toBe(true);
    expect(CODEX_SECRET_FILE.test(p), p).toBe(true);
  });
  it.each(ORDINARY)("never an ordinary source file: %s", (p) => {
    expect(denied(p), p).toBe(false);
    expect(SECRET_FILE_RE.test(p), p).toBe(false);
  });
});

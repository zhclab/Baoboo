// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { registerOwnSecret, registerPemSecret } from "./own-secrets.js";
import { runnerTokenFile } from "./runner-sock.js";

const readOr = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

export function approvalKeySecret(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const j = JSON.parse(text) as { pkcs8?: unknown };
    return typeof j.pkcs8 === "string" ? j.pkcs8 : undefined;
  } catch {
    return undefined;
  }
}

export function loadOwnSecrets(home: string): void {
  registerOwnSecret(readOr(runnerTokenFile(home))?.trim());
  let dirs: string[];
  try {
    dirs = fs.readdirSync(path.join(home, "agents"));
  } catch {
    return;
  }
  for (const d of dirs) {
    registerPemSecret(readOr(path.join(home, "agents", d, "device.key")));
    registerOwnSecret(approvalKeySecret(readOr(path.join(home, "agents", d, "approval.key"))));
  }
}

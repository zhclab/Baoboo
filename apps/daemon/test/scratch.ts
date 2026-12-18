// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";

const made = new Set<string>();
export const removeAllScratch = (): void => {
  for (const d of made) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
    }
    made.delete(d);
  }
};
afterAll(removeAllScratch);
process.once("exit", removeAllScratch);

export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

export interface ScratchOptions {
  mirror?: string;
}

export function testScratch(label: string, o: ScratchOptions = {}): string {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`)));
  made.add(base);
  if (!o.mirror) return base;
  const rel = path.normalize(o.mirror);
  if (path.isAbsolute(rel) || rel.startsWith(".."))
    throw new Error(
      `testScratch: mirror must be a package folder inside the repository: ${o.mirror}`,
    );
  const pkg = path.join(base, rel);
  fs.mkdirSync(pkg, { recursive: true });
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(base, "node_modules"), "dir");
  const pkgModules = path.join(REPO_ROOT, rel, "node_modules");
  if (fs.existsSync(pkgModules)) fs.symlinkSync(pkgModules, path.join(pkg, "node_modules"), "dir");
  fs.copyFileSync(path.join(REPO_ROOT, "package.json"), path.join(base, "package.json"));
  const pkgJson = path.join(REPO_ROOT, rel, "package.json");
  if (fs.existsSync(pkgJson)) fs.copyFileSync(pkgJson, path.join(pkg, "package.json"));
  return pkg;
}

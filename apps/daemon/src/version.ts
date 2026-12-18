// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

declare const __BAOBOO_VERSION__: string | undefined;
declare const __BAOBOO_COMMIT__: string | undefined;

export interface VersionInfo {
  version: string;
  commit: string;
  tree: "clean" | "dirty" | "unknown";
}

export function treeOf(commit: string): VersionInfo["tree"] {
  if (commit.endsWith("+dirty")) return "dirty";
  return /^[0-9a-f]{7,40}$/.test(commit) ? "clean" : "unknown";
}

export function versionInfo(): VersionInfo {
  if (typeof __BAOBOO_VERSION__ !== "undefined") {
    const commit = typeof __BAOBOO_COMMIT__ !== "undefined" ? __BAOBOO_COMMIT__ : "unknown";
    return { version: __BAOBOO_VERSION__, commit, tree: treeOf(commit) };
  }
  try {
    const p = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json");
    const v = (JSON.parse(fs.readFileSync(p, "utf8")) as { version?: string }).version;
    return { version: v ?? "unknown", commit: "source", tree: "unknown" };
  } catch {
    return { version: "unknown", commit: "source", tree: "unknown" };
  }
}

export const versionLine = (): string => {
  const v = versionInfo();
  return `baoboo ${v.version} (commit ${v.commit})`;
};

export function compareVersions(a: string, b: string): number {
  const pa = a
    .split("-")[0]!
    .split(".")
    .map((x) => Number.parseInt(x, 10) || 0);
  const pb = b
    .split("-")[0]!
    .split(".")
    .map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

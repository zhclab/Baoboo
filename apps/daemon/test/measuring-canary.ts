// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { hostGuardConfig } from "../src/core/host-guard.js";

function realish(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const r = fs.realpathSync.native(cur);
      return rest.length ? path.join(r, ...rest.reverse()) : r;
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}

export function isMeasuringCanaryPath(
  measuringDir: string,
  runRoot: string | undefined,
  pid: number,
  p: string,
): boolean {
  const rel = path.relative(measuringDir, p).split(path.sep);
  if (rel.length !== 2 || rel.includes("..")) return false;
  const name = rel[1]!;
  if (rel[0] === "projects")
    return (
      runRoot !== undefined &&
      name.startsWith(`${runRoot.replace(/[^A-Za-z0-9]/g, "-")}-tmp-canary-project-`)
    );
  if (rel[0] !== "sessions" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  return name === `${pid}.json` || new RegExp(`^${pid}\\.[0-9a-f]{32}\\.key$`).test(name);
}

export function admitMeasuringCanary(
  paths: readonly string[],
  runRoot: string | undefined,
  pid: number,
): void {
  const active = hostGuardConfig();
  if (!active?.measuring) throw new Error("admitMeasuringCanary: no test login is admitted");
  const root = runRoot ? realish(runRoot) : undefined;
  const checked = paths.map((p) => {
    const r = realish(p);
    if (!isMeasuringCanaryPath(active.measuring!.dir, root, pid, r))
      throw new Error(
        `admitMeasuringCanary: ${p} is not a canary path of this run in the test login`,
      );
    return r;
  });
  (active.roots as string[]).push(...checked);
}

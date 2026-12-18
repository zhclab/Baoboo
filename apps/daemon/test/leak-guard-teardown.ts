// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const st = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
    return st !== "" && !st.startsWith("Z");
  } catch {
    return false;
  }
}

export interface TeardownDeps {
  kill?: (pid: number) => void;
  alive?: (pid: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export async function teardownTemp(
  dir: string,
  children: ReadonlyMap<number, string>,
  boundMs = 5000,
  d: TeardownDeps = {},
): Promise<string[]> {
  const kill =
    d.kill ??
    ((pid: number) => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
      }
    });
  const alive = d.alive ?? processAlive;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? Date.now;
  const deadline = now() + boundMs;
  const problems: string[] = [];
  for (const pid of children.keys()) kill(pid);
  let left = [...children.keys()].filter(alive);
  while (left.length && now() < deadline) {
    await sleep(25);
    left = left.filter(alive);
  }
  if (left.length) {
    for (const pid of left)
      problems.push(
        `child process would not stop within ${boundMs} ms: pid ${pid}: ${children.get(pid)}; its temp folder is left as it is (${dir})`,
      );
    return problems;
  }
  let late: string[] | undefined;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      if (late)
        problems.push(
          `something still wrote into the temp folder after the file ended (its removal had to be retried): ${dir}; it held: ${late.slice(0, 8).join(", ") || "(nothing)"}`,
        );
      return problems;
    } catch (e) {
      if (!late)
        try {
          late = fs.readdirSync(dir);
        } catch {
          late = [];
        }
      if (now() >= deadline) {
        let rest: string[] = [];
        try {
          rest = fs.readdirSync(dir);
        } catch {
        }
        problems.push(
          `temp folder could not be removed (${(e as NodeJS.ErrnoException).code ?? String(e)}): ${dir}; still in it: ${rest.slice(0, 8).join(", ") || "(nothing)"}`,
        );
        return problems;
      }
      await sleep(25);
    }
  }
}

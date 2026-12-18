// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { testOnlyEnv } from "../core/buildflags.js";
import { codexHomeDir } from "../core/host-config.js";
import fs from "node:fs";
import path from "node:path";
import { escapesUp } from "../core/paths.js";

export class RealCodexHomeError extends Error {
  constructor(readonly target: string) {
    super(`test guard: ${target} is the real Codex home; a test must use a scratch CODEX_HOME`);
    this.name = "RealCodexHomeError";
  }
}

function realish(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const r = fs.realpathSync(cur);
      return rest.length ? path.join(r, ...rest.reverse()) : r;
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}
const inside = (child: string, root: string): boolean => {
  const rel = path.relative(root, child);
  return rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel));
};

export function assertNotRealCodexHomeInTests(
  codexHome: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const realHome = testOnlyEnv(env, "BAOBOO_TEST_REAL_HOME");
  if (!realHome) return;
  if (inside(realish(codexHome), realish(codexHomeDir({}, realHome))))
    throw new RealCodexHomeError(codexHome);
}

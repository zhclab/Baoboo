// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { locateHostConfig } from "./host-config.js";
import { linkDecoyKeychains } from "./host-guard.js";
import { escapesUp } from "./paths.js";

export class RealConfigError extends Error {
  constructor(why: string) {
    super(`refusing to start a host on the owner's real configuration: ${why}`);
    this.name = "RealConfigError";
  }
}

export const realUserHome = (): string =>
  fs.realpathSync(process.env.BAOBOO_TEST_REAL_HOME ?? os.userInfo().homedir);

const real = (p: string): string => {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
};
const within = (p: string, root: string): boolean => {
  const r = path.relative(root, p);
  return r === "" || (!escapesUp(r) && !path.isAbsolute(r));
};

export function assertScratchHostEnv(
  env: NodeJS.ProcessEnv,
  opts: { realHome?: string; measuringDir?: string } = {},
): void {
  const home = opts.realHome ?? realUserHome();
  const h = env.HOME ? real(env.HOME) : undefined;
  const loc = locateHostConfig("claudeCode", { env, home: env.HOME ?? home });
  const cfg = loc.via === "env" ? loc.dir : undefined;
  if (cfg) {
    const c = real(cfg);
    const own = [".claude", ".claude.json"].map((n) => path.join(home, n));
    if (own.some((o) => c === o || within(c, o)))
      throw new RealConfigError(`CLAUDE_CONFIG_DIR is ${cfg}`);
    const measuring = opts.measuringDir !== undefined && c === real(opts.measuringDir);
    const top = within(c, home) ? path.relative(home, c).split(path.sep)[0] : undefined;
    if (!measuring && top !== undefined && /^\.claude/.test(top))
      throw new RealConfigError(
        `CLAUDE_CONFIG_DIR ${cfg} is a login of the real home and not the named test login`,
      );
    return;
  }
  if (h === undefined || h === home)
    throw new RealConfigError(
      "CLAUDE_CONFIG_DIR is not set, so the host would use ~/.claude.json of the real home",
    );
}

export interface ScratchHost {
  home: string;
  configDir: string;
  tmp: string;
  env: (base?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

export function scratchHost(root: string, measuring?: { dir: string }): ScratchHost {
  const home = path.join(root, "host-home");
  const tmp = path.join(root, "host-tmp");
  const configDir = measuring?.dir ?? path.join(root, "host-config");
  for (const d of [home, tmp, ...(measuring ? [] : [configDir])])
    fs.mkdirSync(d, { recursive: true });
  const rh = realUserHome();
  if (within(real(root), rh) && real(root) === rh)
    throw new RealConfigError(`scratch root ${root} is the real home`);
  if (measuring) linkDecoyKeychains(home, rh);
  const env = (base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = {
      ...base,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: tmp,
      CLAUDE_CONFIG_DIR: configDir,
      CODEX_HOME: path.join(home, ".codex"),
    };
    assertScratchHostEnv(e, {
      realHome: rh,
      ...(measuring ? { measuringDir: measuring.dir } : {}),
    });
    return e;
  };
  return { home, configDir, tmp, env };
}

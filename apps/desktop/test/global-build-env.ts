// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export function decoyBuildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const run = env.BAOBOO_TEST_RUN_ROOT;
  if (!run) throw new Error("BAOBOO_TEST_RUN_ROOT is not set: this build has no decoy home");
  const at = (...p: string[]): string => {
    const d = path.join(run, ...p);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const home = at("home");
  const tmp = at("tmp");
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CACHE_HOME: at("home", ".cache"),
    XDG_CONFIG_HOME: at("home", ".config"),
    XDG_DATA_HOME: at("home", ".local", "share"),
    XDG_STATE_HOME: at("home", ".local", "state"),
    npm_config_cache: at("home", ".npm"),
  };
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_CONFIG_VARS, realHostConfigPlaces } from "../src/core/host-config.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function realPlacesOf(env: NodeJS.ProcessEnv): string[] {
  const home = env.BAOBOO_TEST_REAL_HOME ?? env.HOME ?? os.homedir();
  return realHostConfigPlaces(env, home);
}

const REAL_PLACES_AT_LOAD =
  process.env.BAOBOO_TEST_REAL_HOST_PLACES ?? realPlacesOf(process.env).join(path.delimiter);
const REAL_HOST_VARS_AT_LOAD =
  process.env.BAOBOO_TEST_REAL_HOST_VARS ??
  JSON.stringify(
    Object.fromEntries(
      HOST_CONFIG_VARS.filter((v) => (process.env[v] ?? "") !== "").map((v) => [v, process.env[v]]),
    ),
  );

export function removeHostConfigVars(env: NodeJS.ProcessEnv, keep: readonly string[] = []): void {
  for (const v of HOST_CONFIG_VARS) if (!keep.includes(v)) delete env[v];
}

export const RUN_OWNER_FILE = "owner.pid";

export function testRunEnv(o: { keepHostVars?: readonly string[] } = {}): Record<string, string> {
  const realTmp = process.env.BAOBOO_TEST_REAL_TMP ?? fs.realpathSync(os.tmpdir());
  const realHome = process.env.BAOBOO_TEST_REAL_HOME ?? process.env.HOME ?? os.homedir();
  const inherited = process.env.BAOBOO_TEST_RUN_ROOT;
  const run = inherited ?? fs.mkdtempSync(path.join(realTmp, "baoboo-test-run-"));
  const owner = inherited ? (process.env.BAOBOO_TEST_RUN_OWNER ?? "") : String(process.pid);
  const realPlaces = REAL_PLACES_AT_LOAD;
  removeHostConfigVars(process.env, o.keepHostVars);
  const decoyHome = path.join(run, "home");
  const tmp = path.join(run, "tmp");
  const stateDir = path.join(run, "state");
  for (const d of [decoyHome, tmp, stateDir]) fs.mkdirSync(d, { recursive: true });
  if (!inherited) fs.writeFileSync(path.join(run, RUN_OWNER_FILE), owner);
  const env: Record<string, string> = {
    BAOBOO_TEST: "1",
    BAOBOO_TEST_RUN_ROOT: run,
    BAOBOO_TEST_RUN_OWNER: owner,
    BAOBOO_TEST_ROOTS: [run, repoRoot].join(path.delimiter),
    BAOBOO_TEST_REAL_HOME: realHome,
    BAOBOO_TEST_REAL_TMP: realTmp,
    BAOBOO_TEST_STATE_DIR: stateDir,
    HOME: decoyHome,
    USERPROFILE: decoyHome,
    TMPDIR: tmp,
    BAOBOO_TEST_REAL_HOST_PLACES: realPlaces,
    BAOBOO_TEST_OWN_USE_PLATFORM: "darwin",
    BAOBOO_TEST_PAIR_ANSWER: "yes",
  };
  Object.assign(process.env, {
    BAOBOO_TEST_RUN_ROOT: run,
    BAOBOO_TEST_RUN_OWNER: owner,
    BAOBOO_TEST_REAL_TMP: realTmp,
    BAOBOO_TEST_REAL_HOME: realHome,
    BAOBOO_TEST_STATE_DIR: stateDir,
    BAOBOO_TEST_REAL_HOST_PLACES: realPlaces,
    BAOBOO_TEST_REAL_HOST_VARS: REAL_HOST_VARS_AT_LOAD,
  });
  return env;
}

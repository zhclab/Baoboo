// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostGuardConfig, linkDecoyKeychains, machineTempRoots } from "../src/core/host-guard.js";
import { REALHOST_VAR, checkMeasuringFolder, classifyProbe } from "../src/core/realhost.js";
import {
  HostPathRefused,
  type RealBaobooCheck as RealCheck,
  hostOnlyPath,
} from "../scripts/lib/host-path.mjs";

export { classifyProbe, type RealHostProbe } from "../src/core/realhost.js";

export interface RealHost {
  ready(): Promise<boolean>;
  readonly cause: string | undefined;
  readonly dir: string | undefined;
  failUnlessMeasured(): void;
  notMeasured(why: string): never;
}

export function reportNotMeasured(file: string, why: string): void {
  process.stderr.write(`\nNOT MEASURED ${file}: ${why}\n`);
  const report = process.env.BAOBOO_REALHOST_REPORT;
  if (report)
    fs.appendFileSync(
      report,
      JSON.stringify({
        file,
        verdict: "NOT MEASURED",
        cause: why,
        at: new Date().toISOString(),
      }) + "\n",
    );
}

export function hostStartPath(
  claudeBin: string,
  env: NodeJS.ProcessEnv = process.env,
  realCheck: RealCheck = {},
): { ok: true; path: string } | { ok: false; cause: string } {
  if (!env.BAOBOO_REALHOST_REPORT)
    return {
      ok: false,
      cause:
        "not started through the real-host runner (the e2e tests' src/realhost/run.mjs --label <name> -- <command>)",
    };
  const root = env.BAOBOO_TEST_RUN_ROOT ?? os.tmpdir();
  try {
    return {
      ok: true,
      path: hostOnlyPath(
        path.join(root, `host-bin-${process.pid}`),
        [claudeBin],
        env.PATH ?? "",
        realCheck,
      ),
    };
  } catch (e) {
    if (e instanceof HostPathRefused) return { ok: false, cause: e.message };
    throw e;
  }
}

export function realHost(file: string, claudeBin = "claude"): RealHost {
  let done: Promise<boolean> | undefined;
  let cause: string | undefined;
  let dir: string | undefined;
  const notMeasured = (why: string): false => {
    cause = why;
    reportNotMeasured(file, why);
    return false;
  };
  const check = async (): Promise<boolean> => {
    const realHome = process.env.BAOBOO_TEST_REAL_HOME ?? os.userInfo().homedir;
    const m = checkMeasuringFolder(process.env[REALHOST_VAR], {
      realHome,
      scratchRoots: machineTempRoots(process.env),
    });
    if (!m.ok) return notMeasured(m.reason);
    const admitted = hostGuardConfig()?.measuring?.dir;
    if (admitted !== m.dir)
      return notMeasured(
        `the test guard did not admit ${m.dir} (is the run guarded and ${REALHOST_VAR} exported?)`,
      );
    const hp = hostStartPath(claudeBin);
    if (!hp.ok) return notMeasured(hp.cause);
    process.env.PATH = hp.path;
    process.env.CLAUDE_CONFIG_DIR = m.dir;
    try {
      linkDecoyKeychains(process.env.HOME!, realHome);
    } catch (e) {
      return notMeasured(
        `the decoy home could not get its keychain link: ${String(e).slice(0, 160)}`,
      );
    }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "realhost-probe-"));
    const s = spawnSync(
      claudeBin,
      [
        "-p",
        "--model",
        "haiku",
        "--output-format",
        "json",
        "--strict-mcp-config",
        "Reply only: ok",
      ],
      { cwd, encoding: "utf8", timeout: 120_000 },
    );
    fs.rmSync(cwd, { recursive: true, force: true });
    const why = classifyProbe({
      status: s.status,
      stdout: s.stdout ?? "",
      stderr: s.stderr ?? "",
      ...(s.error ? { error: s.error.message } : {}),
    });
    if (why) return notMeasured(why);
    dir = m.dir;
    process.stderr.write(`\nMEASURING ${file}: host login ${m.dir} is signed in\n`);
    if (process.env.BAOBOO_REALHOST_REPORT)
      fs.appendFileSync(
        process.env.BAOBOO_REALHOST_REPORT,
        JSON.stringify({ file, verdict: "MEASURING", at: new Date().toISOString() }) + "\n",
      );
    return true;
  };
  return {
    ready: () => (done ??= check()),
    get cause() {
      return cause;
    },
    get dir() {
      return dir;
    },
    failUnlessMeasured() {
      if (cause !== undefined) throw new Error(`NOT MEASURED: ${cause}`);
    },
    notMeasured(why): never {
      notMeasured(why);
      throw new Error(`NOT MEASURED: ${why}`);
    },
  };
}

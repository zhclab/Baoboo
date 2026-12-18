// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { spawn } from "./host-spawn.js";
import { errorMessage } from "./util.js";
import { updateFile } from "./replace-file.js";
import { dlBase, fetchLatest } from "../commands/update.js";
import { compareVersions, versionInfo } from "../version.js";
import { fetchSigned } from "./release-sig.js";
import { appBundleOf } from "../commands/app-entry.js";
import { liveCopyDir, readPending, recordInstalled } from "./update-guard.js";
import { settleSwap } from "./swap-recovery.js";
import {
  collectInstallReceipt,
  failedInstallGuidance,
  INSTALL_REPORT_ENV,
  installResult,
  limitInstallerDrain,
  type InstallRun,
} from "./install-recovery.js";
import { observeReadiness } from "../commands/status-ready.js";
import {
  INCONCLUSIVE,
  NO_REPLY,
  readinessDecision,
  readinessGuidance,
  restartRecovery,
  type ReadinessObservation,
  type RestartObservation,
} from "../commands/install-readiness.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const file = (home: string): string => path.join(home, "auto-update.json");

interface RestartPending {
  from: string;
  to: string;
  phase?: "requested" | "verified";
}

interface AutoState {
  restart?: RestartPending;
  auto?: boolean;
  checked_at?: number;
  failed?: { version: string; at: number };
}
function read(home: string): AutoState {
  try {
    return JSON.parse(fs.readFileSync(file(home), "utf8")) as AutoState;
  } catch {
    return {};
  }
}
function patch(home: string, f: (s: AutoState) => AutoState): boolean {
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    updateFile(
      file(home),
      (cur) => {
        let s: AutoState = {};
        try {
          if (cur !== undefined) s = JSON.parse(cur) as AutoState;
        } catch {
        }
        return { next: JSON.stringify(f(s)), result: true };
      },
      { newMode: 0o600 },
    );
    return true;
  } catch {
    return false;
  }
}

export const BAD_VERSION_EXIT = 4;
export const RETRY_WAITS_MS: readonly number[] = [2, 5, 15, 30, 60, 120].map((m) => m * 60_000);

export const autoUpdateEnabled = (home: string): boolean => read(home).auto !== false;
export function setAutoUpdate(home: string, on: boolean): boolean {
  return patch(home, (s) => ({ ...s, auto: on }));
}

export const NO_CHECKED_NPM =
  "auto-update: not updating: no npm was found next to this Node.js that only you can change";

export interface AutoUpdateDeps {
  execPath?: string;
  home: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => number;
  currentVersion?: string;
  inFlight: () => boolean;
  runInstaller: (script: string, env: NodeJS.ProcessEnv) => Promise<number | InstallRun>;
  restartService: () => Promise<RestartObservation>;
  observeInstalled?: () => Promise<ReadinessObservation>;
  log: { info(m: string, x?: unknown): void; warn(m: string, x?: unknown): void };
  settleSwap?: () => unknown;
  releaseKeys?: string[];
}

export type AutoResult =
  | "disabled"
  | "no_base"
  | "not_due"
  | "current"
  | "busy"
  | "restart_requested"
  | "ready"
  | "restart_pending"
  | "kept_old"
  | "error";

const retryable = (r: AutoResult | undefined): boolean =>
  r === undefined ||
  r === "error" ||
  r === "kept_old" ||
  r === "restart_pending" ||
  r === "restart_requested";

function pendingInstallMatches(home: string, pending: RestartPending): boolean {
  const installed = readPending(home);
  return (
    installed?.from === pending.from && installed.to === pending.to && !installed.rollback_wanted
  );
}

async function restartInstalled(
  d: AutoUpdateDeps,
  pending: RestartPending,
  lastRestartAt?: number,
): Promise<AutoResult> {
  const clock = d.now ?? Date.now;
  const finish = (phase: NonNullable<RestartPending["phase"]>) =>
    patch(d.home, (s) => ({
      ...s,
      checked_at: clock(),
      restart: { from: pending.from, to: pending.to, phase },
    }));
  if (lastRestartAt !== undefined) {
    const observation = await (
      d.observeInstalled ?? (() => observeReadiness({ home: d.home }))
    )().catch(() => INCONCLUSIVE);
    if (!pendingInstallMatches(d.home, pending)) {
      d.log.warn(
        readinessGuidance(readinessDecision(INCONCLUSIVE, "check", { expected: pending.to })),
      );
      return "restart_pending";
    }
    if (observation.code === 0 && observation.version === pending.to) {
      if (pending.phase !== "verified") {
        finish("verified");
        d.log.info(readinessDecision(observation, "check").sentence);
      }
      return "ready";
    }
    if (
      observation.code !== 1 &&
      !(observation.code === 0 && observation.version === pending.from)
    ) {
      const answer =
        observation.code === 0
          ? { code: 2 as const, reason: "other_version" as const, version: observation.version }
          : observation;
      d.log.warn(readinessGuidance(readinessDecision(answer, "check", { expected: pending.to })));
      return "restart_pending";
    }
    if (read(d.home).auto === false) return "disabled";
    const now = clock();
    if (pending.phase && now < lastRestartAt) {
      patch(d.home, (s) =>
        s.checked_at === lastRestartAt &&
        s.restart?.from === pending.from &&
        s.restart.to === pending.to &&
        s.restart.phase === pending.phase
          ? { ...s, checked_at: now }
          : s,
      );
    }
    if (pending.phase && now - lastRestartAt < DAY_MS)
      return pending.phase === "requested" ? "restart_requested" : "restart_pending";
  }
  if (d.inFlight()) return "busy";
  let proof: RestartObservation;
  try {
    proof = await d.restartService();
  } catch {
    proof = { kind: "refused", reason: "failed" };
  }
  if (proof?.kind === "requested") {
    finish("requested");
    d.log.info(
      "Baoboo's files were installed. A restart was requested; the new version hasn't been verified yet.",
    );
    return "restart_requested";
  }
  const decision =
    proof?.kind === "stopped"
      ? readinessDecision(NO_REPLY, "manual", { attempt: "stopped", expected: pending.to })
      : restartRecovery(
          proof?.kind === "refused"
            ? proof
            : { kind: "refused", reason: proof?.kind === "none" ? "not_stopped" : "unknown" },
          pending.to,
        );
  d.log.warn(readinessGuidance(decision));
  return "restart_pending";
}

const checking = new Set<string>();

export async function autoUpdateOnce(
  d: AutoUpdateDeps,
  force = false,
  o: { tooOld?: boolean } = {},
): Promise<AutoResult> {
  const home = path.resolve(d.home);
  if (checking.has(home)) return "busy";
  checking.add(home);
  try {
    return await checkAndUpdate(d, force, o.tooOld ?? false);
  } finally {
    checking.delete(home);
  }
}

async function checkAndUpdate(
  d: AutoUpdateDeps,
  force: boolean,
  tooOld: boolean,
): Promise<AutoResult> {
  const env = d.env ?? process.env;
  const now = (d.now ?? Date.now)();
  const st = read(d.home);
  if (appBundleOf(d.execPath)) return "disabled";
  if (st.auto === false || env.BAOBOO_NO_UPDATE_CHECK) return "disabled";
  const cur = d.currentVersion ?? versionInfo().version;
  const restart = st.restart;
  if (
    restart?.from === cur &&
    st.failed?.version !== restart.to &&
    pendingInstallMatches(d.home, restart)
  ) {
    if (d.inFlight()) return "busy";
    return restartInstalled(d, restart, st.checked_at ?? 0);
  }
  const base = dlBase(env, d.home);
  if (!base) return "no_base";
  if (!force && now - (st.checked_at ?? 0) < DAY_MS) return "not_due";
  const f = d.fetch ?? fetch;
  let latest;
  try {
    latest = await fetchLatest(base, f, 8000, d.releaseKeys);
  } catch (e) {
    d.log.info("Baoboo couldn't check the update. It will try again.", { error: errorMessage(e) });
    return "error";
  }
  if (compareVersions(latest.version, cur) <= 0) {
    patch(d.home, (s) => ({ ...s, checked_at: now, restart: undefined }));
    return "current";
  }
  if (!tooOld && st.failed && st.failed.version === latest.version && now - st.failed.at < DAY_MS)
    return "not_due";
  if (d.inFlight()) return "busy";
  if (!/^[0-9a-f]{64}$/i.test(latest.sha256 ?? "")) {
    d.log.warn("auto-update: the release information has no checksum; not updating", {
      version: latest.version,
    });
    patch(d.home, (s) => ({ ...s, checked_at: now }));
    return "error";
  }
  let script: string;
  try {
    script = (
      await fetchSigned(f, base, "install.sh", {
        timeoutMs: 30_000,
        ...(d.releaseKeys ? { keys: d.releaseKeys } : {}),
      })
    ).toString("utf8");
  } catch (e) {
    d.log.warn("Baoboo couldn't download or verify the installer. It will try again.", {
      error: errorMessage(e),
    });
    return "error";
  }
  const activeInstall = readPending(d.home);
  if (
    d.inFlight() ||
    (activeInstall && (activeInstall.to !== cur || activeInstall.rollback_wanted))
  )
    return "busy";
  if (read(d.home).auto === false) return "disabled";
  const installer = installResult(
    await Promise.resolve()
      .then(() =>
        d.runInstaller(script, {
          ...env,
          BAOBOO_VERSION: latest.version,
          BAOBOO_DL_BASE: base,
          BAOBOO_EXPECT_SHA256: latest.sha256!,
          BAOBOO_RESTARTS_AFTER: "1",
          BAOBOO_KEEP_PREVIOUS: "1",
          BAOBOO_NO_UPDATE_CHECK: "1",
        }),
      )
      .catch((): InstallRun => ({ code: 1, kind: "launch_failed", advice: "missing" })),
  );
  const { code } = installer;
  if (code !== 0) {
    (d.settleSwap ?? (() => settleSwap(liveCopyDir())))();
    d.log.warn(failedInstallGuidance(installer, false, true), { wanted: latest.version, code });
    if (code === BAD_VERSION_EXIT)
      patch(d.home, (s) => ({
        ...s,
        checked_at: now,
        failed: { version: latest.version, at: now },
      }));
    return "kept_old";
  }
  const installed = { from: cur, to: latest.version };
  recordInstalled(d.home, { ...installed, notes: latest.notes_en });
  patch(d.home, (s) => ({ ...s, failed: undefined, restart: installed }));
  return restartInstalled(d, installed);
}

export type UpdaterStop = (() => void) & {
  nudge: (stillNeeded: () => boolean) => void;
};

export function startAutoUpdater(
  d: AutoUpdateDeps,
  o: {
    firstMs?: number;
    busyMs?: number;
    dayMs?: number;
    nudgeMs?: number;
    retryWaitsMs?: readonly number[];
  } = {},
): UpdaterStop {
  const waits = o.retryWaitsMs ?? RETRY_WAITS_MS;
  let broken = 0;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const run = async (): Promise<void> => {
    if (stopped) return;
    let again = o.dayMs ?? DAY_MS;
    try {
      const r = await autoUpdateOnce(d);
      if (r === "busy") again = o.busyMs ?? 5 * 60_000;
      else if (retryable(r)) {
        again = o.nudgeMs !== undefined ? o.nudgeMs : waits[Math.min(broken, waits.length - 1)]!;
        broken++;
      } else broken = 0;
    } catch {
      again = waits[Math.min(broken++, waits.length - 1)]!;
    }
    if (!stopped) {
      timer = setTimeout(() => void run(), again);
      timer.unref?.();
    }
  };
  timer = setTimeout(() => void run(), o.firstMs ?? 10 * 60_000);
  timer.unref?.();
  let nudgeTimer: NodeJS.Timeout | undefined;
  let nudging = false;
  let tries = 0;
  const nudge = (stillNeeded: () => boolean): void => {
    if (stopped || nudging || nudgeTimer) return;
    const go = async (): Promise<void> => {
      nudgeTimer = undefined;
      if (stopped || !stillNeeded()) return;
      nudging = true;
      d.log.info(
        "Baoboo needs a newer version to keep your AIs online. It is checking for it now.",
      );
      let r: AutoResult | undefined;
      try {
        r = await autoUpdateOnce(d, true, { tooOld: true });
      } catch {
      }
      nudging = false;
      if (r !== "ready" && !stopped && stillNeeded()) {
        const broken = retryable(r);
        const wait = broken ? waits[Math.min(tries++, waits.length - 1)]! : 15 * 60_000;
        nudgeTimer = setTimeout(() => void go(), o.nudgeMs ?? wait);
        nudgeTimer.unref?.();
      }
    };
    void go();
  };
  const stop = (() => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (nudgeTimer) clearTimeout(nudgeTimer);
  }) as UpdaterStop;
  stop.nudge = nudge;
  return stop;
}

export const INSTALLER_LIMIT_MS = 10 * 60_000;
export async function runShell(
  script: string,
  env: NodeJS.ProcessEnv,
  log: AutoUpdateDeps["log"],
  limitMs = INSTALLER_LIMIT_MS,
): Promise<number> {
  return (await runShellReported(script, env, log, limitMs)).code;
}

function runShellReported(
  script: string,
  env: NodeJS.ProcessEnv,
  log: AutoUpdateDeps["log"],
  limitMs = INSTALLER_LIMIT_MS,
): Promise<InstallRun> {
  return new Promise((resolve) => {
    const receipt = collectInstallReceipt(script);
    const p = spawn("/bin/sh", ["-s"], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      env: { ...env, ...INSTALL_REPORT_ENV },
      detached: true,
    });
    limitInstallerDrain(p);
    const killer = setTimeout(() => {
      log.warn("auto-update: the installer ran too long and was stopped", {});
      try {
        if (p.pid) process.kill(-p.pid, "SIGKILL");
      } catch {
        p.kill("SIGKILL");
      }
    }, limitMs);
    killer.unref();
    let said = "";
    const keep = (b: Buffer): void => {
      receipt.output(b);
      said = (said + String(b)).slice(-4000);
    };
    p.stdout.on("data", keep);
    p.stderr.on("data", keep);
    p.stdio[3]?.on("data", receipt.report);
    p.stdio[3]?.on("error", receipt.invalidate);
    p.on("error", () => {
      clearTimeout(killer);
      resolve({ code: 1, kind: "launch_failed", advice: "missing" });
    });
    p.on("close", (c, signal) => {
      clearTimeout(killer);
      if (c !== 0 && said.trim()) log.warn("auto-update: what the installer said:\n" + said.trim());
      resolve(receipt.outcome(c, signal));
    });
    p.stdin.on("error", () => undefined);
    p.stdin.end(script);
  });
}

export function npmCliFor(
  execPath: string = process.execPath,
  o: { stat?: (p: string) => fs.Stats | undefined } = {},
): string | undefined {
  const stat =
    o.stat ??
    ((p: string) => {
      try {
        return fs.statSync(p);
      } catch {
        return undefined;
      }
    });
  let real = execPath;
  try {
    real = fs.realpathSync(execPath);
  } catch {
  }
  const seen = new Set<string>();
  for (const node of [real, execPath]) {
    const cli = path.join(
      path.dirname(node),
      "..",
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    if (seen.has(cli)) continue;
    seen.add(cli);
    const st = stat(cli);
    if (!st || !st.isFile()) continue;
    const dir = stat(path.dirname(cli));
    if ((st.mode & 0o022) !== 0 || !dir || (dir.mode & 0o022) !== 0) continue;
    return path.resolve(cli);
  }
  return undefined;
}

export function realAutoUpdateDeps(o: {
  home: string;
  env?: NodeJS.ProcessEnv;
  inFlight: () => boolean;
  log: AutoUpdateDeps["log"];
  restartService: () => Promise<RestartObservation>;
}): AutoUpdateDeps {
  return {
    home: o.home,
    env: o.env,
    inFlight: o.inFlight,
    log: o.log,
    restartService: o.restartService,
    runInstaller: (script, env) => runShellReported(script, env, o.log),
  };
}

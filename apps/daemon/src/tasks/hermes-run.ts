// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import type { HostFailureReason } from "@baoboo/protocol";
import { makeTaskTemp, type RunTemp } from "../headless/run-temp.js";
import { startProcess, type RunHandle, type RunResult } from "../headless/proc.js";
import type { MaStatus } from "../session-bind/presence.js";
import { startHermesRelay, type HermesRelay, type RelayUpstream } from "./hermes-relay.js";
import {
  findHermesInstall,
  folderSecrets,
  forkSessionByCopy,
  hermesAnswer,
  hermesArgs,
  hermesCommand,
  hermesEnv,
  hermesProfile,
  HermesRunHeld,
  ownerHomeDenies,
  OTHERS_CLOSED_ROOTS,
  writeLaunchctlShim,
  writeHermesHome,
  type ForkResult,
  type HermesLevel,
} from "./hermes-task.js";

export interface HermesRunInput {
  level: HermesLevel;
  resolvedBin: string;
  home: string;
  ownerHermesHome: string;
  folder: string;
  runTemp: RunTemp;
  upstream: RelayUpstream;
  model: string;
  prompt: string;
  forkFrom?: string | undefined;
  loginFiles?: readonly string[];
  uid?: number;
  user?: string;
  ownedRoots?: readonly string[];
  fetchImpl?: typeof fetch;
}

export interface PreparedHermesRun {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  relay: HermesRelay;
  fork: ForkResult | undefined;
  hermesHome: string;
  finish(run: RunResult): {
    status: MaStatus;
    answer: string | undefined;
    failure?: HostFailureReason;
  };
  close(): Promise<void>;
}

const listDir = (d: string): string[] => {
  try {
    return fs.readdirSync(d);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

export async function prepareHermesRun(i: HermesRunInput): Promise<PreparedHermesRun> {
  const ownerHome = fs.realpathSync(i.ownerHermesHome);
  const install = findHermesInstall(i.resolvedBin, ownerHome);
  const runTemp = fs.realpathSync(i.runTemp.dir);
  const folder = fs.realpathSync(i.folder);
  const loginFiles = [
    path.join(ownerHome, "auth.json"),
    path.join(ownerHome, ".env"),
    ...(i.loginFiles ?? []),
  ];
  const relay = await startHermesRelay({
    upstream: i.upstream,
    ...(i.fetchImpl ? { fetchImpl: i.fetchImpl } : {}),
  });
  try {
    const hermesHome = path.join(runTemp, "home");
    writeHermesHome(hermesHome, {
      level: i.level,
      relayPort: relay.port,
      token: relay.token,
      model: i.model,
    });
    const profile = hermesProfile({
      level: i.level,
      home: i.home,
      folder,
      runTemp,
      install,
      ownerHomeDenied: ownerHomeDenies(ownerHome, install.roots, listDir),
      secrets: folderSecrets(folder, loginFiles),
      ownedRoots: i.ownedRoots ?? OTHERS_CLOSED_ROOTS,
      relayPort: relay.port,
    });
    const user = i.user ?? path.basename(i.home);
    const shimDir = path.join(runTemp, "bin");
    writeLaunchctlShim(shimDir);
    const env = hermesEnv({
      shimDir,
      level: i.level,
      home: i.home,
      user,
      hermesHome,
      folder,
      tempEnv: i.runTemp.env,
    });
    let fork: ForkResult | undefined;
    if (i.forkFrom !== undefined) {
      const init = hermesCommand(profile, install.entry, ["sessions", "list"]);
      const h = startProcess({
        command: init.command,
        args: init.args,
        env,
        cwd: folder,
        timeoutMs: 60_000,
      });
      const r = await h.result;
      fork =
        r.exitCode === 0
          ? forkSessionByCopy({
              sourceDb: path.join(ownerHome, "state.db"),
              sessionId: i.forkFrom,
              destDb: path.join(hermesHome, "state.db"),
              scratchDir: path.join(runTemp, "fork"),
              endpoint: { baseUrl: `http://127.0.0.1:${relay.port}/v1`, model: i.model },
            })
          : { ok: false, reason: "fork_failed" };
    }
    const cmd = hermesCommand(
      profile,
      install.entry,
      hermesArgs({
        level: i.level,
        prompt: i.prompt,
        resumeId: fork?.ok ? i.forkFrom : undefined,
        usageFile: fork?.ok ? undefined : path.join(runTemp, "usage.json"),
      }),
    );
    return {
      ...cmd,
      env,
      cwd: folder,
      relay,
      fork,
      hermesHome,
      finish: (run) => {
        const answer = hermesAnswer(run.stdout);
        const fail = relay.firstFailure()?.reason;
        if (run.timedOut)
          return { status: { kind: "failed", reason: "timeout" }, answer: undefined };
        if (run.cancelled)
          return { status: { kind: "failed", reason: "cancelled" }, answer: undefined };
        if (run.spawnError)
          return { status: { kind: "failed", reason: "host_did_not_start" }, answer: undefined };
        if (fail)
          return { status: { kind: "failed", reason: fail }, answer: undefined, failure: fail };
        if (run.exitCode !== 0)
          return { status: { kind: "failed", reason: "host_error" }, answer: undefined };
        if (!answer)
          return { status: { kind: "failed", reason: "empty_result" }, answer: undefined };
        return { status: { kind: "done", reason: null }, answer };
      },
      close: () => relay.close(),
    };
  } catch (e) {
    await relay.close();
    throw e;
  }
}

export interface HermesAskResult {
  status: MaStatus;
  answer: string | undefined;
  forked: boolean;
  forkRefused?: string;
  run?: RunResult;
  refusedRequests: ReadonlyArray<{ method: string; path: string }>;
  forwarded: number;
}

export async function runHermesAsk(
  i: Omit<HermesRunInput, "level" | "runTemp"> & {
    timeoutMs: number;
    onStart?: (h: RunHandle) => void;
    runTemp?: RunTemp;
  },
): Promise<HermesAskResult> {
  const runTemp = i.runTemp ?? makeTaskTemp();
  try {
    let prep: PreparedHermesRun;
    try {
      prep = await prepareHermesRun({ ...i, level: "ask", runTemp });
    } catch (e) {
      return {
        status: { kind: "failed", reason: e instanceof HermesRunHeld ? e.reason : "host_config" },
        answer: undefined,
        forked: false,
        refusedRequests: [],
        forwarded: 0,
      };
    }
    try {
      const h = startProcess({
        command: prep.command,
        args: prep.args,
        env: prep.env,
        cwd: prep.cwd,
        timeoutMs: i.timeoutMs,
        waitForTree: true,
      });
      i.onStart?.(h);
      const run = await h.result;
      const f = prep.finish(run);
      return {
        status: f.status,
        answer: f.answer,
        forked: prep.fork?.ok === true,
        ...(prep.fork && !prep.fork.ok ? { forkRefused: prep.fork.reason } : {}),
        run,
        refusedRequests: prep.relay.refused(),
        forwarded: prep.relay.forwarded(),
      };
    } finally {
      await prep.close();
    }
  } finally {
    if (!i.runTemp) runTemp.remove();
  }
}

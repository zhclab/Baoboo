// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { startProcess, type RunHandle, type RunResult } from "../headless/proc.js";
import { ensureAiTempFolder, makeTaskTemp, type RunTemp } from "../headless/run-temp.js";
import { tryKernelLock } from "../core/lock.js";
import type { HostRules } from "../session-bind/host-rules.js";
import type { MaStatus } from "../session-bind/presence.js";
import { streamOutcome, type StreamEvent } from "../session-bind/turns.js";
import { parseStream } from "./ask-claude.js";
import {
  assertHardenedCodexArgs,
  checkInventory,
  codexFreshTokens,
  codexTaskArgs,
  codexTaskEnv,
  lineageLines,
  parseCodexTaskOutput,
  rolloutInventory,
  subagentThreads,
  type InventoryVerdict,
} from "./codex-task.js";
import { changeSet, type ChangeSet } from "./sandbox-changes.js";
import { sandboxArgs, sandboxEnv, sandboxReadDenies, sandboxSettings } from "./sandbox-claude.js";
import {
  COPY_CACHE,
  CopyError,
  createPlace,
  ensureBase,
  hardLinkedInTree,
  placeFor,
  prepareCopy,
  provenOurs,
  removePlace,
  snapshot,
  type CopyPlace,
  type PrepareResult,
} from "./sandbox-copy.js";
import { clearExported, exportOutbox, type ExportEntry } from "./sandbox-export.js";
import {
  DISK_FLOOR_BYTES,
  DISK_GROWTH_BYTES,
  freeBytes,
  sweepTaskProcesses,
  treeBytes,
  watchDisk,
  type SweepResult,
} from "./sandbox-guard.js";
import { prepareHermesRun, type HermesRunInput, type PreparedHermesRun } from "./hermes-run.js";
import { HermesRunHeld } from "./hermes-task.js";
import { CHECK_BOUND_MS, untilChecked, type LockWaiter } from "../session-bind/grants-files.js";
import { SettingsTooLarge, settingsWithinLimit } from "../headless/sandbox.js";

export interface SandboxRunInput {
  claudeBin: string;
  cacheDir: string;
  home: string;
  project: string;
  stillThere?: () => boolean;
  dataDir: string;
  agentDir: string;
  sourceSessionId: string;
  forkId: string;
  forkKey: string;
  ownerToken: string;
  continueFork: boolean;
  baseTree?: string | undefined;
  mcpConfig: string;
  toolNames: readonly string[];
  prompt: (o: { depsNote?: "timeout" | "failed" | undefined; tempDir: string }) => string;
  codex?: {
    bin: string;
    home: string;
    mcpUrl: string;
    bearer: { name: string; value: string };
    devRoots: readonly string[];
    taskTools: readonly string[];
    featureCheck?: () => Promise<boolean>;
  };
  hermes?: Omit<HermesRunInput, "level" | "folder" | "runTemp" | "prompt" | "forkFrom">;
  turnWaitMs?: number;
  aiHandle: string;
  otherAiHandles: readonly string[];
  model?: string | undefined;
  timeoutMs: number;
  envBase: NodeJS.ProcessEnv;
  rules: HostRules;
  exportDir: string;
  taskId: string;
  mayStart: (lw: LockWaiter) => boolean | "busy";
  onStage?: (stage: "preparing_copy" | "running" | "collecting") => void;
  onStart?: (h: RunHandle) => void;
  onEvent?: (ev: StreamEvent) => void;
  freeBytes?: (dir: string) => number;
  sweep?: typeof sweepTaskProcesses;
  diskGrowth?: number;
  diskPollMs?: number;
}

export interface SandboxRunResult {
  outcome: "done" | "failed" | "cancelled" | "unknown";
  reason?: string;
  place?: CopyPlace;
  prepared?: PrepareResult;
  baseTree?: string;
  run?: RunResult;
  status?: MaStatus;
  initSessionId?: string | undefined;
  answer?: string | undefined;
  hermesForked?: boolean;
  freshTokens?: number | undefined;
  usageJson?: string | undefined;
  sweep?: SweepResult;
  diskOverBytes?: number;
  postTree?: string;
  set?: ChangeSet;
  patchFile?: string;
  exports: ExportEntry[];
  started: boolean;
}

function usage(events: StreamEvent[]): { fresh?: number; json?: string } {
  const r = [...events].reverse().find((e) => e.type === "result");
  const u = r?.usage as Record<string, unknown> | undefined;
  if (!u) return {};
  const n = (k: string): number | undefined =>
    typeof u[k] === "number" && Number.isFinite(u[k]) ? (u[k] as number) : undefined;
  const parts = [n("input_tokens"), n("cache_creation_input_tokens"), n("output_tokens")];
  if (parts.some((p) => p === undefined)) return { json: JSON.stringify(u) };
  return { fresh: parts.reduce((s, p) => s! + p!, 0), json: JSON.stringify(u) };
}

export async function runSandbox(i: SandboxRunInput): Promise<SandboxRunResult> {
  const exports: ExportEntry[] = [];
  const free = i.freeBytes ?? freeBytes;
  if (free(i.cacheDir) < DISK_FLOOR_BYTES)
    return { outcome: "failed", reason: "disk_floor", exports, started: false };
  i.onStage?.("preparing_copy");
  let place: CopyPlace;
  let prepared: PrepareResult | undefined;
  let baseTree = i.baseTree;
  let base: string;
  try {
    base = ensureBase(i.cacheDir);
  } catch {
    return { outcome: "failed", reason: "task_folder", exports, started: false };
  }
  if (i.continueFork) {
    place = placeFor(base, i.forkKey);
    if (!provenOurs(base, i.forkKey, i.ownerToken) || !baseTree)
      return { outcome: "failed", reason: "copy_gone", exports, started: false };
  } else {
    try {
      place = createPlace(base, i.forkKey, i.ownerToken);
    } catch (e) {
      return {
        outcome: "failed",
        reason: e instanceof CopyError ? e.code : "copy_place",
        exports,
        started: false,
      };
    }
    try {
      prepared = await prepareCopy(i.project, place);
      baseTree = prepared.baseTree;
    } catch (e) {
      removePlace(base, i.forkKey, i.ownerToken);
      return {
        outcome: "failed",
        reason: e instanceof CopyError ? e.code : "prepare",
        exports,
        started: false,
      };
    }
  }
  const dropNew = (reason: string): SandboxRunResult => {
    if (!i.continueFork) removePlace(base, i.forkKey, i.ownerToken);
    return {
      outcome: "failed",
      reason,
      exports,
      started: false,
      ...(prepared ? { prepared } : {}),
    };
  };
  if (i.stillThere && !i.stillThere()) return dropNew("project_gone");
  let work: string;
  let workId: { dev: bigint; ino: bigint };
  try {
    work = fs.realpathSync(place.work);
    const st = fs.statSync(work, { bigint: true });
    workId = { dev: st.dev, ino: st.ino };
  } catch {
    return dropNew("copy_gone");
  }
  const workHolds = (): boolean => {
    try {
      const st = fs.statSync(work, { bigint: true });
      return (
        st.isDirectory() &&
        st.dev === workId.dev &&
        st.ino === workId.ino &&
        fs.realpathSync(work) === work
      );
    } catch {
      return false;
    }
  };
  const turn = await withSandboxTurn(
    sandboxLockDir(i.dataDir),
    i.turnWaitMs ?? i.timeoutMs + 60_000,
    async () => {
      if (i.stillThere && !i.stillThere()) return dropNew("project_gone");
      if (!workHolds()) return dropNew("copy_gone");
      let runTemp: RunTemp;
      try {
        for (const h of [i.aiHandle, ...i.otherAiHandles]) ensureAiTempFolder(h);
        runTemp = makeTaskTemp();
      } catch {
        return dropNew("run_temp");
      }
      try {
        return await runInCopy(i, {
          base,
          place,
          prepared,
          baseTree,
          work,
          runTemp,
          exports,
          dropNew,
        });
      } finally {
        runTemp.remove();
      }
    },
  );
  return turn === "busy"
    ? dropNew("sandbox_busy")
    : turn === "no_lock"
      ? dropNew("sandbox_lock")
      : turn;
}

export const sandboxLockDir = (dataDir: string): string => path.join(dataDir, "locks");

let sandboxTail: Promise<unknown> = Promise.resolve();

export async function withSandboxTurn<T>(
  lockDir: string,
  boundMs: number,
  fn: () => Promise<T>,
  pollMs = 100,
): Promise<T | "busy" | "no_lock"> {
  const deadline = Date.now() + boundMs;
  const before = sandboxTail;
  let done!: () => void;
  const mine = new Promise<void>((res) => (done = res));
  sandboxTail = before.then(() => mine);
  let timer: NodeJS.Timeout | undefined;
  const waited = await Promise.race([
    before.then(
      () => "turn" as const,
      () => "turn" as const,
    ),
    new Promise<"busy">((res) => (timer = setTimeout(() => res("busy"), boundMs))),
  ]);
  clearTimeout(timer);
  if (waited === "busy") {
    void before.finally(done);
    return "busy";
  }
  try {
    let release: (() => void) | undefined;
    for (;;) {
      let r: (() => void) | "busy";
      try {
        fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
        r = tryKernelLock(path.join(lockDir, "sandbox"));
      } catch {
        return "no_lock";
      }
      if (r !== "busy") {
        release = r;
        break;
      }
      const left = deadline - Date.now();
      if (left <= 0) return "busy";
      await new Promise((res) => setTimeout(res, Math.min(pollMs, left)));
    }
    try {
      return await fn();
    } finally {
      release();
    }
  } finally {
    done();
  }
}

async function runInCopy(
  i: SandboxRunInput,
  x: {
    base: string;
    place: CopyPlace;
    prepared: PrepareResult | undefined;
    baseTree: string | undefined;
    work: string;
    runTemp: RunTemp;
    exports: ExportEntry[];
    dropNew: (reason: string) => SandboxRunResult;
  },
): Promise<SandboxRunResult> {
  const { base, place, prepared, baseTree, work, runTemp, exports, dropNew } = x;
  const tempDir = fs.realpathSync(runTemp.dir);
  const cx = i.codex;
  let mcpPath: string | undefined;
  let settingsPath: string | undefined;
  if (!cx && !i.hermes) {
    const denies = sandboxReadDenies({
      home: i.home,
      copy: work,
      runTemp: tempDir,
      taskDir: fs.realpathSync(place.task),
      project: i.project,
      dataDir: i.dataDir,
      agentDir: i.agentDir,
      hostConfigDir: (() => {
        try {
          return i.envBase.CLAUDE_CONFIG_DIR
            ? fs.realpathSync(i.envBase.CLAUDE_CONFIG_DIR)
            : undefined;
        } catch {
          return i.envBase.CLAUDE_CONFIG_DIR;
        }
      })(),
    });
    if (!denies.ok) return dropNew(denies.reason);
    mcpPath = path.join(place.task, "mcp.json");
    settingsPath = path.join(place.task, "sandbox-settings.json");
    let settings: string;
    try {
      settings = settingsWithinLimit(sandboxSettings(denies.deny, work, tempDir, i.toolNames));
    } catch (e) {
      if (e instanceof SettingsTooLarge) return dropNew("settings_too_large");
      throw e;
    }
    fs.writeFileSync(mcpPath, i.mcpConfig, { mode: 0o600 });
    fs.writeFileSync(settingsPath, settings, { mode: 0o600 });
  } else if (cx?.featureCheck && !(await cx.featureCheck())) {
    return dropNew("host_config");
  }
  let hermes: PreparedHermesRun | undefined;
  if (i.hermes) {
    if (!(await untilChecked(i.mayStart))) {
      if (mcpPath) fs.rmSync(mcpPath, { force: true });
      if (!i.continueFork) removePlace(base, i.forkKey, i.ownerToken);
      return { outcome: "cancelled", reason: "permission_changed", exports, started: false };
    }
    try {
      hermes = await prepareHermesRun({
        ...i.hermes,
        level: "sandbox",
        folder: work,
        runTemp,
        prompt: i.prompt({ depsNote: prepared?.deps.note, tempDir }),
        forkFrom: i.sourceSessionId || undefined,
      });
    } catch (e) {
      return dropNew(e instanceof HermesRunHeld ? e.reason : "host_config");
    }
  }
  const lw: LockWaiter = {};
  const end = Date.now() + CHECK_BOUND_MS;
  let may = i.mayStart(lw);
  while (may === "busy") {
    await new Promise((r) => setTimeout(r, 25));
    if (Date.now() >= end) lw.over = true;
    may = i.mayStart(lw);
    if (may === "busy" && lw.over) may = false;
  }
  if (!may) {
    await hermes?.close();
    if (mcpPath) fs.rmSync(mcpPath, { force: true });
    if (!i.continueFork) removePlace(base, i.forkKey, i.ownerToken);
    return { outcome: "cancelled", reason: "permission_changed", exports, started: false };
  }
  i.onStage?.("running");
  const startBytes = treeBytes(work) ?? 0;
  let diskOver: number | undefined;
  let initSessionId: string | undefined;
  const taskHome = path.join(place.task, "home");
  if (cx) fs.mkdirSync(taskHome, { recursive: true, mode: 0o700 });
  const codexArgs = cx
    ? {
        level: "sandbox" as const,
        sourceThreadId: i.sourceSessionId,
        continueThreadId: i.continueFork ? i.forkId : undefined,
        cwd: work,
        model: i.model,
        devRoots: cx.devRoots,
        mcp: { url: cx.mcpUrl, bearerEnv: cx.bearer.name },
        runTemp: tempDir,
      }
    : undefined;
  const h = hermes
    ? startProcess({
        command: hermes.command,
        args: hermes.args,
        env: hermes.env,
        cwd: hermes.cwd,
        timeoutMs: i.timeoutMs,
        waitForTree: true,
      })
    : codexArgs
      ? startProcess({
          command: cx!.bin,
          args: (() => {
            const argv = codexTaskArgs(codexArgs);
            assertHardenedCodexArgs(argv, "sandbox");
            return argv;
          })(),
          env: codexTaskEnv({
            level: "sandbox",
            base: i.envBase,
            codexHome: cx!.home,
            taskHome,
            tmpDir: tempDir,
            cacheDir: path.join(work, COPY_CACHE),
            bearer: cx!.bearer,
          }),
          cwd: work,
          stdin: i.prompt({ depsNote: prepared?.deps.note, tempDir }),
          timeoutMs: i.timeoutMs,
          waitForTree: true,
        })
      : startProcess({
          command: i.claudeBin,
          args: sandboxArgs({
            sourceSessionId: i.sourceSessionId,
            forkId: i.forkId,
            continueFork: i.continueFork,
            mcpConfigPath: mcpPath!,
            settingsPath: settingsPath!,
            model: i.model,
            runTemp: tempDir,
          }),
          env: sandboxEnv(i.envBase, work, undefined, runTemp.env),
          cwd: work,
          stdin: i.prompt({ depsNote: prepared?.deps.note, tempDir }),
          timeoutMs: i.timeoutMs,
          waitForTree: true,
          onLine: (stream, line) => {
            if (stream !== "stdout" || !line.startsWith("{") || line.length > 1024 * 1024) return;
            try {
              const ev = JSON.parse(line) as StreamEvent;
              if (
                ev.type === "system" &&
                ev.subtype === "init" &&
                typeof ev.session_id === "string"
              )
                initSessionId ??= ev.session_id;
              i.onEvent?.(ev);
            } catch {
            }
          },
        });
  i.onStart?.(h);
  const stopDisk = watchDisk({
    copy: work,
    startBytes,
    growth: i.diskGrowth ?? DISK_GROWTH_BYTES,
    ...(i.diskPollMs ? { pollMs: i.diskPollMs } : {}),
    onOver: (b) => {
      diskOver = b;
      h.cancel();
    },
  });
  let run: RunResult;
  try {
    run = await h.result;
    await h.tree?.catch(() => undefined);
  } finally {
    stopDisk();
    if (mcpPath) fs.rmSync(mcpPath, { force: true });
    await hermes?.close();
  }
  i.onStage?.("collecting");
  let status: MaStatus;
  let u: { fresh?: number | undefined; json?: string | undefined };
  let inventory: InventoryVerdict | undefined;
  let answer: string | undefined;
  if (hermes) {
    const f = hermes.finish(run);
    status = f.status;
    answer = f.answer;
    u = {};
  } else if (cx) {
    const out = parseCodexTaskOutput(run.stdout);
    initSessionId = out.threadId;
    u = {
      fresh: codexFreshTokens(out.usage),
      json: out.usage ? JSON.stringify(out.usage) : undefined,
    };
    status =
      run.exitCode === 0 && !out.failed && out.turnCompleted && out.threadId
        ? { kind: "done", reason: null }
        : { kind: "failed", reason: run.spawnError ? "host_did_not_start" : "crashed" };
    if (status.kind === "done") {
      const lines = lineageLines(cx.home, out.threadId!);
      inventory = subagentThreads(cx.home, out.threadId!).length
        ? { ok: false, why: "subagent_started" }
        : lines
          ? checkInventory(rolloutInventory(lines), {
              level: "sandbox",
              cwd: work,
              codexHome: cx.home,
              devRoots: cx.devRoots,
              denyFiles: [],
              taskTools: cx.taskTools,
              runTemp: tempDir,
            })
          : { ok: false, why: "no_rollout" };
    }
  } else {
    const events = parseStream(run.stdout);
    status = streamOutcome(events, i.forkId, i.rules);
    u = usage(events);
  }
  if (run.timedOut) status = { kind: "failed", reason: "timeout" };
  else if (run.cancelled) status = { kind: "failed", reason: "cancelled" };
  const common = {
    place,
    ...(prepared ? { prepared } : {}),
    baseTree: baseTree!,
    run,
    status,
    initSessionId,
    ...(hermes ? { answer, hermesForked: hermes.fork?.ok === true } : {}),
    freshTokens: u.fresh,
    usageJson: u.json,
    exports,
    started: true,
  };
  const sweep = await (i.sweep ?? sweepTaskProcesses)({
    roots: [fs.realpathSync(place.root), tempDir],
  });
  if (!sweep.ok) return { ...common, sweep, outcome: "unknown", reason: `sweep_${sweep.reason}` };
  if (inventory && !inventory.ok)
    return { ...common, sweep, outcome: "failed", reason: `codex_${inventory.why}` };
  const after = treeBytes(work);
  if (after === undefined || after - startBytes > (i.diskGrowth ?? DISK_GROWTH_BYTES))
    diskOver = after === undefined ? Number.POSITIVE_INFINITY : after - startBytes;
  if (diskOver !== undefined)
    return { ...common, sweep, diskOverBytes: diskOver, outcome: "failed", reason: "disk" };
  if (status.kind !== "done")
    return {
      ...common,
      sweep,
      outcome: run.cancelled ? "cancelled" : "failed",
      reason: status.reason ?? "failed",
    };
  let postTree: string;
  let set: ChangeSet;
  try {
    postTree = await snapshot(work, place.task);
    const links = hardLinkedInTree(work, place.task, postTree);
    if (!links || links.length > 0)
      return { ...common, sweep, outcome: "failed", reason: "hard_link" };
    set = await changeSet(work, place.task, baseTree!, postTree);
  } catch {
    return { ...common, sweep, outcome: "failed", reason: "snapshot" };
  }
  const patchFile = path.join(place.task, `change-${i.taskId}.patch`);
  fs.writeFileSync(patchFile, set.patch, { mode: 0o600 });
  exports.push(...exportOutbox(work, i.exportDir));
  clearExported(work, exports);
  return { ...common, sweep, postTree, set, patchFile, outcome: "done" };
}

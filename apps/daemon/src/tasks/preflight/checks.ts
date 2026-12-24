// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import {
  dirNow,
  movedClaudeDir,
  sessionClaudeEnv,
  type DirSource,
} from "../../core/host-config.js";
import fs from "node:fs";
import path from "node:path";
import type { GrantLevel, HostLevels, LevelSupport } from "@baoboo/protocol";
import { startProcess } from "../../headless/proc.js";
import { levelVerdict, versionVerdict, type HostRules } from "../../session-bind/host-rules.js";
import {
  projectDirsOf,
  readRecordsFrom,
  transcriptPath,
  type TranscriptRecord,
} from "../../session-bind/transcript.js";
import { TaskReplyHost } from "../reply-mcp.js";
import { lastTurnEnded, streamOutcome, type StreamEvent } from "../../session-bind/turns.js";
import { nullLogger, type Logger } from "../../core/logger.js";
import { errorMessage } from "../../core/util.js";
import { hostLevelsFor, type HostName, type LevelGates } from "../admission.js";
import { askEnv, askHoldFor, type AskHoldReason } from "../ask-claude.js";
import {
  SETTINGS_STRIPPED,
  selfCheckFailedLine,
  settingsStep,
  writeSelfCheck,
  clearSelfCheck,
  readSelfCheck,
} from "./self-check-words.js";
import { claudeLoginLine } from "../../status/claude-login-line.js";
import {
  ASK_PROBE_REV,
  FORK_FINAL_LINE,
  askProbeForkArgs,
  askSeedPrompt,
  judgeAskFork,
  judgeAskSeed,
  askProbeShape,
  askProbeArgs,
  askProbePrompt,
  cleanAskProbe,
  firedCanary,
  judgeAskProbe,
  planAskProbe,
  PROBE_USAGE_LIMIT,
  type ProbeOutcome,
} from "./ask-probe.js";
import {
  FORMAT_NOT_LEARNED,
  PreflightCache,
  keyOf,
  programId,
  retryDue,
  type PreflightEntry,
  type PreflightKey,
  type PreflightResult,
} from "./cache.js";
import { learnKinds, withLearnedKinds, type ProbeTranscript } from "./learned-kinds.js";
import {
  findCaller,
  type CallerSeams,
  type CallerVerdict,
  type ProgramIdentity,
} from "./caller.js";
import {
  claudeAuthProbe,
  isGitProject,
  isUnsafeWorkdir,
  loginState,
  type AuthProbe,
  type LoginState,
} from "./gates.js";

export const PROBE_TIMEOUT_MS = 3 * 60_000;
export const PREFLIGHT_RUNNING = "preflight_running";
export const CHECK_EVERY_MS = 5 * 60_000;
export const VERSION_WATCH_MS = 60_000;
export const ASK_HOLD_TTL_MS = 30_000;
export const LOGIN_TTL_MS = 5 * 60_000;
export const LOGIN_RETRY_MS = 15_000;

export interface AdmittedRun {
  version: string;
  key?: string;
}

export interface CheckTarget {
  host: HostName;
  workdir: string;
  ownersOwn?: boolean;
}

export type ProbeRunner = (i: {
  bin: string;
  args: string[];
  cwd: string;
  stdin: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  onPid?: (pid: number) => void;
  signal?: AbortSignal;
}) => Promise<{ stdout: string; timedOut: boolean }>;

const defaultRunner: ProbeRunner = async (i) => {
  const h = startProcess({
    command: i.bin,
    args: i.args,
    env: i.env,
    cwd: i.cwd,
    stdin: i.stdin,
    timeoutMs: i.timeoutMs,
    waitForTree: true,
  });
  if (h.pid !== undefined) i.onPid?.(h.pid);
  i.signal?.addEventListener("abort", () => h.cancel(), { once: true });
  const r = await h.result;
  return { stdout: r.stdout, timedOut: r.timedOut };
};

export interface LevelChecksOptions {
  platform: NodeJS.Platform;
  askForFriends?: boolean;
  claudeBin: string;
  env: NodeJS.ProcessEnv;
  home: string;
  dataDir: string;
  agentDir: string;
  cacheFile: string;
  facts: {
    hostVersion(o?: { fresh?: boolean }): Promise<string | undefined>;
    rules(): HostRules;
    purgeFork(id: string, cwd: string | undefined, dir?: string): boolean;
    revocations?(): Revocations;
  };
  tellOwner?: (line: string) => void;
  versionRead?: (version: string | undefined) => void;
  report?: (r: SelfTestReport) => void;
  caller?: { seams: CallerSeams; teamId?: string };
  probeTimeoutMs?: number;
  claudeDir?: DirSource;
  listDir?: (dir: string) => string[];
  authProbe?: AuthProbe;
  runProbe?: ProbeRunner;
  tmpRoot?: string;
  now?: () => number;
  log?: Logger;
  onChange?: () => void;
}

const no = (reason: string): LevelSupport => ({ state: "unsupported", reason });
const unverified = (reason: string): LevelSupport => ({ state: "unverified", reason });

export class LevelChecks {
  private readonly cache: PreflightCache;
  private readonly now: () => number;
  private readonly log: Logger;
  private login: { state: LoginState; at: number; dir: string | undefined } | undefined;
  private version: string | undefined;
  private program: string | undefined;
  private running: Promise<void> | undefined;
  private ending: AbortController | undefined;
  private leftForNextStart = false;
  private checking = 0;
  private last = "";

  constructor(private readonly o: LevelChecksOptions) {
    this.cache = new PreflightCache(o.cacheFile);
    this.now = o.now ?? Date.now;
    this.log = o.log ?? nullLogger;
  }

  private sessionDir(): string | undefined {
    return this.o.claudeDir ? dirNow(this.o.claudeDir) : undefined;
  }
  private hostEnv(dir: string | undefined): NodeJS.ProcessEnv {
    return sessionClaudeEnv(this.o.env, dir, this.o.home);
  }
  private shape(workdir: string, dir: string | undefined = this.sessionDir()): string {
    const s = askProbeShape(this.o.home, workdir);
    const moved = movedClaudeDir(dir, this.o.home);
    return moved
      ? `${s}@${crypto.createHash("sha256").update(moved).digest("hex").slice(0, 16)}`
      : s;
  }
  private loginNow(): LoginState | undefined {
    return this.login && this.login.dir === this.sessionDir() ? this.login.state : undefined;
  }

  private base(t: CheckTarget) {
    return hostLevelsFor(t.host, this.o.platform, this.o.askForFriends);
  }

  private key(
    level: GrantLevel | typeof ASK_LOCAL_LEVEL,
    t: CheckTarget,
  ): PreflightKey | undefined {
    if (!this.version || !this.program) return undefined;
    return {
      host: t.host,
      version: this.version,
      level,
      program: this.program,
      shape: this.shape(t.workdir),
      rev: ASK_PROBE_REV,
    };
  }

  private programChanged(): boolean {
    return (
      this.program !== undefined && programId(this.o.claudeBin, this.o.env.PATH) !== this.program
    );
  }

  current(t: CheckTarget | undefined): LevelGates {
    if (!t) return {};
    const changed = this.programChanged();
    const k = changed ? undefined : this.key("ask", t);
    const e = k ? this.cache.get(k) : undefined;
    return levelGatesFrom(this.base(t), {
      host: t.host,
      unsafeProjectDir: isUnsafeWorkdir(t.workdir, this.o.home),
      askHold: this.askHold(t),
      gitProject: () => isGitProject(t.workdir),
      login: this.loginNow(),
      versionListed:
        !changed && versionVerdict(this.o.facts.rules(), "registry", this.version) === "listed",
      levelListed: !changed && this.askLevelListed(t),
      askProbe: e?.result,
      askProbeRunning: !!this.running || this.leftForNextStart,
      localAsk: changed ? undefined : this.localAsk(t),
    });
  }

  async check(t: CheckTarget | undefined, o: { fresh?: boolean } = {}): Promise<LevelGates> {
    if (!t) return {};
    const base = this.probeBase(t);
    const confined = base.ask.state === "supported" || base.sandbox.state === "supported";
    if (!confined) {
      clearSelfCheck(this.o.agentDir);
      return this.gatesFor(t);
    }
    this.checking++;
    try {
      const before = programId(this.o.claudeBin, this.o.env.PATH);
      const fresh = o.fresh === true || (this.program !== undefined && before !== this.program);
      const version = await this.o.facts.hostVersion(fresh ? { fresh: true } : undefined);
      const after = programId(this.o.claudeBin, this.o.env.PATH);
      this.version = before === after ? version : undefined;
      this.program = before === after ? after : undefined;
      try {
        this.o.versionRead?.(this.version);
      } catch {
      }
      const dir = this.sessionDir();
      const hostEnv = this.hostEnv(dir);
      if (
        !this.login ||
        this.login.dir !== dir ||
        this.now() - this.login.at >= (this.login.state === "ok" ? LOGIN_TTL_MS : LOGIN_RETRY_MS)
      )
        this.login = {
          state: await loginState(
            this.o.authProbe ??
              claudeAuthProbe(this.o.claudeBin, (a) => {
                if (a.loggedIn !== true) this.log.info("host login check answered", { ...a });
              }),
            askEnv(hostEnv),
            hostEnv,
          ),
          at: this.now(),
          dir,
        };
      this.tellLogin(this.login.state);
    } catch (e) {
      this.log.warn("level check failed", { error: errorMessage(e) });
    } finally {
      this.checking--;
    }
    this.maybeProbe(t);
    return this.gatesFor(t);
  }

  private gatesFor(t: CheckTarget): LevelGates {
    return t.ownersOwn === true ? this.current(t) : this.changed(t);
  }

  private toldLogin: string | undefined;
  private tellLogin(state: LoginState): void {
    if (state === "unknown") return;
    const line = claudeLoginLine(state);
    if (line && line !== this.toldLogin) this.o.tellOwner?.(line);
    this.toldLogin = line;
  }

  private timer: ReturnType<typeof setInterval> | undefined;
  private watchTimer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;

  start(
    target: () => CheckTarget | undefined,
    everyMs: number = CHECK_EVERY_MS,
    watchMs: number = VERSION_WATCH_MS,
  ): void {
    this.clearTimers();
    this.stopped = false;
    this.leftForNextStart = false;
    const run = (fresh = false) =>
      void this.check(target(), { fresh }).catch((e) =>
        this.log.warn("level check failed", { error: errorMessage(e) }),
      );
    run();
    this.timer = setInterval(run, everyMs);
    this.timer.unref?.();
    this.watchTimer = setInterval(() => {
      const t = target();
      if (!t || this.stopped) return;
      const b = this.probeBase(t);
      if (b.ask.state !== "supported" && b.sandbox.state !== "supported") return;
      void this.o.facts
        .hostVersion({ fresh: true })
        .then((v) => {
          if (this.stopped) return;
          if (v !== this.version || programId(this.o.claudeBin, this.o.env.PATH) !== this.program) {
            this.log.info("host version changed", { from: this.version ?? null, to: v ?? null });
            run(true);
          }
        })
        .catch(() => undefined);
    }, watchMs);
    this.watchTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.running || this.checking > 0) this.leftForNextStart = true;
    this.ending?.abort();
  }

  private clearTimers(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.timer = undefined;
    this.watchTimer = undefined;
  }

  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  private changed(t: CheckTarget): LevelGates {
    const g = this.current(t);
    this.tellAgainIfOwed(g);
    const s = JSON.stringify(g);
    if (s !== this.last) {
      const first = this.last === "";
      this.last = s;
      if (!first && !this.stopped) this.o.onChange?.();
    }
    return g;
  }

  private holdMemo:
    | {
        workdir: string;
        dir: string | undefined;
        ownersOwn: boolean;
        at: number;
        hold: AskHoldReason | undefined;
      }
    | undefined;
  private askHold(t: CheckTarget, base = this.base(t)): AskHoldReason | undefined {
    if (base.ask.state !== "supported") return undefined;
    const m = this.holdMemo;
    const dir = this.sessionDir();
    const ownersOwn = t.ownersOwn === true;
    if (
      m &&
      m.workdir === t.workdir &&
      m.dir === dir &&
      m.ownersOwn === ownersOwn &&
      this.now() - m.at < ASK_HOLD_TTL_MS
    )
      return m.hold;
    let hold: AskHoldReason | undefined;
    try {
      hold = askHoldFor({
        home: this.o.home,
        project: t.workdir,
        dataDir: this.o.dataDir,
        agentDir: this.o.agentDir,
        hostDir: dir,
        platform: this.o.platform,
        ...(this.o.listDir ? { list: this.o.listDir } : {}),
        ...(ownersOwn ? { ownersOwn: true } : {}),
      })?.code;
    } catch (e) {
      this.log.warn("could not check the project folder for Ask", { error: errorMessage(e) });
      hold = "folder_not_listable";
    }
    this.holdMemo = { workdir: t.workdir, dir, ownersOwn, at: this.now(), hold };
    return hold;
  }

  private askLevelListed(t: CheckTarget): boolean {
    return (
      t.host === "claude-code" &&
      levelVerdict(this.o.facts.rules(), "claude-code", "ask", this.version) === "listed"
    );
  }

  private lastSkip = "";
  private skip(why: string, f: Record<string, unknown> = {}): void {
    const k = `${why}${JSON.stringify(f)}`;
    if (k === this.lastSkip) return;
    this.lastSkip = k;
    this.log.info("Ask level not checked on this computer", { why, ...f });
  }

  private maybeProbe(t: CheckTarget): void {
    this.probeIfDue(t);
    this.syncNote(t);
  }

  private syncNote(t: CheckTarget): void {
    if (this.running) return;
    if (t.host !== "claude-code" || this.probeBase(t).ask.state !== "supported")
      return clearSelfCheck(this.o.agentDir);
    if (this.eligibility() !== "eligible") return clearSelfCheck(this.o.agentDir);
    const k = this.key(ASK_LOCAL_LEVEL, t);
    if (!k) return clearSelfCheck(this.o.agentDir);
    if (this.localPass.has(keyOf(k))) this.selfMark(this.program, k.version, "passed");
    else if (this.cache.get(k)?.result === "failed")
      this.selfMark(this.program, k.version, "failed");
  }

  private probeIfDue(t: CheckTarget): void {
    if (this.running) return;
    const base = this.probeBase(t);
    const forFriends = this.base(t).ask.state === "supported";
    if (base.ask.state !== "supported" || t.host !== "claude-code") return;
    if (isUnsafeWorkdir(t.workdir, this.o.home)) return this.skip("unsafe_project_dir");
    const login = this.loginNow();
    if (login !== "ok") return this.skip("login", { login: login ?? "unchecked" });
    const hold = this.askHold(t, base);
    if (hold) return this.skip(hold);
    const el = this.eligibility();
    if (el === "revoked") {
      for (const key of [...this.learned.keys()])
        if (key.split("|")[1] === this.version) this.learned.delete(key);
      if (forFriends) this.tellOnce(this.version!, "revoked");
      return this.skip("host_version_revoked", { version: this.version ?? null });
    }
    const local = el === "eligible";
    if (!local) {
      if (versionVerdict(this.o.facts.rules(), "registry", this.version) !== "listed")
        return this.skip("host_version_unverified", { version: this.version ?? null, why: el });
      if (!this.askLevelListed(t))
        return this.skip("no_ask_record", { version: this.version ?? null });
    }
    const k = this.key(local ? ASK_LOCAL_LEVEL : "ask", t);
    if (!k) return this.skip("program_unknown", { bin: this.o.claudeBin });
    const e = this.cache.get(k);
    if (local) {
      if (this.localPass.has(keyOf(k)) || e?.result === "failed") {
        this.selfMark(this.program, k.version, this.localPass.has(keyOf(k)) ? "passed" : "failed");
        return;
      }
      if (e?.result === "passed" && e.local && (!this.o.caller || e.local.program)) {
        this.restorePass(k, e.local);
        this.selfMark(this.program, k.version, "passed");
        return;
      }
    } else if (e?.result === "passed" || e?.result === "failed") return;
    const serial = this.o.facts.rules().serial;
    if (e?.result === "not_passed" && !retryDue(e, this.now(), serial)) return;
    if (this.stopped) {
      this.leftForNextStart = true;
      return;
    }
    const version = k.version;
    const tries =
      e?.result === "not_passed" && e.detail !== FORMAT_NOT_LEARNED ? (e.tries ?? 0) : 0;
    const notPassed = (detail: string, resetsAt?: string) => ({
      result: "not_passed" as const,
      at: this.now(),
      detail,
      ...(resetsAt && detail === PROBE_USAGE_LIMIT ? { resetsAt } : {}),
      ...(detail === FORMAT_NOT_LEARNED ? { serial } : { tries: tries + 1 }),
    });
    const progId = this.program;
    if (local) this.selfMark(progId, version, "checking");
    const ending = new AbortController();
    this.ending = ending;
    if (local)
      ending.signal.addEventListener("abort", () => this.selfMark(progId, version, "not_finished"));
    this.running = (
      local
        ? this.probeAskLocal(version, t.workdir, ending.signal)
        : this.probeAsk(version, t.workdir, ending.signal)
    )
      .then((out) => {
        if (ending.signal.aborted) return;
        this.noteLimit(out);
        if (local && out.result === "passed") {
          this.localPass.add(keyOf(k));
          this.passedVersions.add(`${k.shape}|${k.version}`);
          if (out.kinds?.length) this.learned.set(keyOf(k), [...out.kinds]);
          if (out.program) this.bound.set(keyOf(k), out.program);
          this.passes.set(keyOf(k), { version: k.version, shape: k.shape });
          if (out.program || !this.o.caller)
            this.cache.put(k, {
              result: "passed",
              at: this.now(),
              local: {
                kinds: [...(out.kinds ?? [])].slice(0, 64),
                ...(out.program ? { program: out.program } : {}),
              },
            });
        } else
          this.cache.put(
            k,
            out.result === "not_passed"
              ? notPassed(out.detail, out.resetsAt)
              : {
                  result: out.result,
                  at: this.now(),
                  ...(out.result === "failed" ? { detail: out.detail } : {}),
                },
          );
        const atLimit = out.result === "not_passed" && out.detail === PROBE_USAGE_LIMIT;
        if (local)
          this.selfMark(
            progId,
            version,
            out.result === "passed"
              ? "passed"
              : out.result === "failed"
                ? "failed"
                : "not_finished",
          );
        if (local && !atLimit && forFriends) {
          this.tellOnce(version, ownerOutcome(out));
          this.reportOnce(k, out);
        }
        this.log.info("level check on this computer", {
          level: local ? ASK_LOCAL_LEVEL : "ask",
          version,
          result: out.result,
          ...(out.result !== "passed" ? { detail: out.detail } : {}),
          ...(out.result === "passed" && out.kinds?.length ? { new_kinds: out.kinds } : {}),
        });
      })
      .catch((err) => {
        if (ending.signal.aborted) return;
        this.log.warn("level check could not run", { error: errorMessage(err) });
        try {
          this.cache.put(k, notPassed("crashed"));
        } catch {
        }
        if (local && forFriends) {
          this.tellOnce(version, "not_passed");
          this.reportOnce(k, { result: "not_passed", detail: "crashed" });
        }
      })
      .finally(() => {
        this.running = undefined;
        this.ending = undefined;
        if (!ending.signal.aborted) this.changed(t);
      });
  }

  private selfMark(
    program: string | undefined,
    version: string | undefined,
    result: "passed" | "failed" | "checking" | "not_finished",
  ): void {
    if (program === undefined || version === undefined) return clearSelfCheck(this.o.agentDir);
    const had = readSelfCheck(this.o.agentDir);
    if (
      had &&
      had.result === result &&
      had.program === program &&
      had.version === version &&
      result !== "checking"
    )
      return;
    writeSelfCheck(this.o.agentDir, { result, at: this.now(), program, version });
  }

  private restorePass(k: PreflightKey, l: NonNullable<PreflightEntry["local"]>): void {
    this.localPass.add(keyOf(k));
    this.passedVersions.add(`${k.shape}|${k.version}`);
    if (l.kinds.length) this.learned.set(keyOf(k), [...l.kinds]);
    if (l.program) this.bound.set(keyOf(k), l.program);
    this.passes.set(keyOf(k), { version: k.version, shape: k.shape });
    this.log.info("level check on this computer", {
      level: ASK_LOCAL_LEVEL,
      version: k.version,
      result: "passed",
      kept: true,
    });
  }

  readinessAdmits(t: CheckTarget | undefined, version: string): boolean {
    if (!t || t.host !== "claude-code" || this.base(t).ask.state !== "supported") return false;
    if (
      localAskEligibility(this.o.facts.rules(), version, this.o.facts.revocations?.()) !==
      "eligible"
    )
      return false;
    if (this.version !== version) return true;
    const l = this.localAsk(t);
    return l !== "failed" && l !== "revoked";
  }

  private readonly localPass = new Set<string>();
  private readonly passedVersions = new Set<string>();
  private readonly told = new Set<string>();
  private readonly learned = new Map<string, readonly string[]>();
  private readonly reported = new Set<string>();
  private readonly bound = new Map<string, ProgramIdentity>();
  private readonly passes = new Map<string, { version: string; shape: string }>();
  private lastHeldLine = 0;

  admittedRun(t: CheckTarget | undefined): AdmittedRun | undefined {
    if (!t || t.host !== "claude-code" || !this.version) return undefined;
    const el = this.eligibility();
    if (el === "measured") return { version: this.version };
    const k = this.key(ASK_LOCAL_LEVEL, t);
    return el === "eligible" && k && this.localPass.has(keyOf(k))
      ? { version: this.version, key: keyOf(k) }
      : undefined;
  }

  runVersion(
    t: CheckTarget | undefined,
    reported: string | undefined,
    admitted: AdmittedRun | undefined,
  ): boolean {
    const holds =
      admitted !== undefined &&
      reported === admitted.version &&
      (admitted.key === undefined
        ? localAskEligibility(this.o.facts.rules(), reported, this.o.facts.revocations?.()) ===
          "measured"
        : this.localPass.has(admitted.key) &&
          localAskEligibility(this.o.facts.rules(), reported, this.o.facts.revocations?.()) ===
            "eligible");
    if (holds) return true;
    this.log.warn("an Ask run reported another host version; stopped before it answered", {
      reported: reported ?? null,
      admitted: admitted?.version ?? null,
    });
    if (t) void this.check(t, { fresh: true }).catch(() => undefined);
    return false;
  }

  replyCheck(
    t: CheckTarget | undefined,
  ):
    | ((pid: number | undefined, remotePort: number, serverPort: number) => Promise<boolean>)
    | undefined {
    const caller = this.o.caller;
    if (!caller || !t || this.localAsk(t) !== "passed") return undefined;
    const k = this.key(ASK_LOCAL_LEVEL, t);
    if (!k) return undefined;
    const bound = this.bound.get(keyOf(k));
    return async (pid, remotePort, serverPort) => {
      const v: CallerVerdict =
        pid === undefined || !bound
          ? { kind: "cannot_tell", why: pid === undefined ? "no_process" : "no_bound_program" }
          : await findCaller(
              {
                rootPid: pid,
                remotePort,
                serverPort,
                bound,
                ...(caller.teamId ? { teamId: caller.teamId } : {}),
              },
              caller.seams,
            );
      if (v.kind === "ok") return true;
      this.log.warn("an answer was held back", { why: v.why, kind: v.kind, version: k.version });
      if (v.kind === "mismatch") {
        this.localPass.delete(keyOf(k));
        this.bound.delete(keyOf(k));
        this.learned.delete(keyOf(k));
        try {
          this.cache.remove(k);
        } catch {
        }
        this.heldLine("mismatch");
        void this.check(t, { fresh: true }).catch(() => undefined);
      } else this.heldLine("cannot_tell");
      this.changed(t);
      return false;
    };
  }

  private heldLine(kind: "mismatch" | "cannot_tell"): void {
    if (this.stopped || this.now() - this.lastHeldLine < HELD_LINE_EVERY_MS) return;
    this.lastHeldLine = this.now();
    this.o.tellOwner?.(heldBackLine(kind));
  }

  learnedKinds(t: CheckTarget | undefined): readonly string[] {
    if (!t || this.localAsk(t) !== "passed") return [];
    const k = this.key(ASK_LOCAL_LEVEL, t);
    return (k && this.learned.get(keyOf(k))) || [];
  }

  private reportOnce(k: PreflightKey, out: ProbeOutcome): void {
    const key = `${k.program}|${k.version}|${out.result}|${out.result === "passed" ? "" : out.detail}`;
    if (this.reported.has(key) || this.stopped || !this.o.report) return;
    this.reported.add(key);
    try {
      this.o.report({
        host: "claude-code",
        version: k.version,
        result: out.result,
        detail: out.result === "passed" ? null : out.detail.slice(0, 80),
        new_kinds: out.result === "passed" ? [...(out.kinds ?? [])] : [],
      });
    } catch (e) {
      this.log.warn("self-test report failed", { error: errorMessage(e) });
    }
  }

  private eligibility(): LocalAskEligibility {
    return localAskEligibility(this.o.facts.rules(), this.version, this.o.facts.revocations?.());
  }

  askHostProblem(
    t: CheckTarget | undefined,
  ): "preflight_failed" | "host_version_revoked" | undefined {
    if (!t || t.host !== "claude-code") return;
    const el = this.eligibility();
    if (el === "revoked") return "host_version_revoked";
    if (el !== "eligible") return;
    const k = this.key(ASK_LOCAL_LEVEL, t);
    if (!k || this.localPass.has(keyOf(k))) return;
    const r = this.cache.get(k)?.result;
    if (r === "failed" || r === "not_passed") return "preflight_failed";
  }

  private localAsk(t: CheckTarget): GateFacts["localAsk"] {
    if (t.host !== "claude-code") return undefined;
    const el = this.eligibility();
    if (el === "revoked") return "revoked";
    if (el !== "eligible") return undefined;
    const k = this.key(ASK_LOCAL_LEVEL, t);
    if (!k) return undefined;
    if (this.localPass.has(keyOf(k))) return "passed";
    return this.cache.get(k)?.result === "failed" ? "failed" : undefined;
  }

  askTable(
    t: CheckTarget | undefined,
    sourceVersions: readonly string[] = [],
  ): HostRules | undefined {
    if (!t || this.programChanged() || this.localAsk(t) !== "passed" || !this.version)
      return undefined;
    const rules = this.o.facts.rules();
    const rev = this.o.facts.revocations?.();
    const shape = this.shape(t.workdir);
    const extra = sourceVersions.filter(
      (v) =>
        v !== this.version &&
        this.passedVersions.has(`${shape}|${v}`) &&
        localAskEligibility(rules, v, rev) === "eligible",
    );
    const k = this.key(ASK_LOCAL_LEVEL, t);
    return withLearnedKinds(
      withAskVersions(rules, [this.version, ...new Set(extra)]),
      this.version,
      (k && this.learned.get(keyOf(k))) || [],
    );
  }

  ownerTable(t: CheckTarget | undefined): HostRules | undefined {
    const versions = this.ownerVersions(t);
    if (!versions.length) return undefined;
    let table = withAskVersions(
      this.o.facts.rules(),
      versions.map((v) => v.version),
    );
    for (const v of versions) table = withLearnedKinds(table, v.version, v.kinds);
    return table;
  }

  ownerAdmitTable(t: CheckTarget | undefined): HostRules | undefined {
    if (!t || this.programChanged()) return undefined;
    const k = this.key(ASK_LOCAL_LEVEL, t);
    if (!k || !this.localPass.has(keyOf(k)) || !this.bound.has(keyOf(k))) return undefined;
    return this.ownerTable(t);
  }

  private ownerVersions(
    t: CheckTarget | undefined,
  ): { version: string; kinds: readonly string[] }[] {
    if (!t || t.host !== "claude-code" || !this.o.caller?.teamId) return [];
    const rules = this.o.facts.rules();
    const rev = this.o.facts.revocations?.();
    const shape = this.shape(t.workdir);
    const out = new Map<string, readonly string[]>();
    for (const [key, p] of this.passes) {
      if (p.shape !== shape || !this.localPass.has(key) || !this.bound.has(key)) continue;
      if (localAskEligibility(rules, p.version, rev) !== "eligible") continue;
      out.set(p.version, [
        ...new Set([...(out.get(p.version) ?? []), ...(this.learned.get(key) ?? [])]),
      ]);
    }
    return [...out].map(([version, kinds]) => ({ version, kinds }));
  }

  ownerHoldReason(t: CheckTarget | undefined): OwnerHoldReason {
    if (!t || t.host !== "claude-code") return "not_claude_code";
    if (this.o.platform !== "darwin") return "platform";
    if (!this.o.caller?.teamId) return "no_caller_check";
    const el = this.eligibility();
    if (el === "revoked") return "revoked";
    if (el === "revocations_unknown") return "revocations_unknown";
    if (el !== "eligible" && el !== "measured") return "named";
    if (isUnsafeWorkdir(t.workdir, this.o.home) || this.askHold(t, this.probeBase(t)))
      return "protected_folder";
    const login = this.loginNow();
    if (login === "env_credential") return "env_login";
    if (login === "no_stored_login") return "no_login";
    const k = this.key(ASK_LOCAL_LEVEL, t);
    if (k && !this.localPass.has(keyOf(k))) {
      const r = this.cache.get(k)?.result;
      if (r === "failed") return "failed";
      if (r === "not_passed" && !this.running) return "not_passed";
    }
    return "checking";
  }

  private probeBase(t: CheckTarget) {
    const b = this.base(t);
    if (b.ask.state === "supported" || !this.ownerProbeOn(t)) return b;
    return hostLevelsFor(t.host, this.o.platform, true);
  }
  private ownerProbeOn(t: CheckTarget): boolean {
    return (
      t.host === "claude-code" &&
      this.o.platform === "darwin" &&
      !!this.o.caller?.teamId &&
      hostLevelsFor(t.host, this.o.platform, true).ask.state === "supported"
    );
  }

  askOpenLocally(t: CheckTarget | undefined): boolean {
    if (!t || t.host !== "claude-code" || this.base(t).ask.state !== "supported") return false;
    if (this.eligibility() !== "eligible") return false;
    const g = this.current(t).ask;
    if (g === undefined || g.state === "supported" || g.reason === PREFLIGHT_RUNNING) return true;
    const l = this.localAsk(t);
    return l !== "failed" && l !== "revoked" && this.running === undefined && this.probePending();
  }

  private probePending(): boolean {
    return this.version !== undefined && this.checking > 0;
  }

  async askOpenNow(t: CheckTarget | undefined): Promise<boolean> {
    if (!t) return false;
    await this.check(t);
    return this.askOpenLocally(t);
  }

  private limit: { at: number; resetsAt?: string } | undefined;
  private noteLimit(out: ProbeOutcome): void {
    if (out.result !== "not_passed" || out.detail !== PROBE_USAGE_LIMIT) {
      this.limit = undefined;
      return;
    }
    const first = !this.limit;
    this.limit = { at: this.now(), ...(out.resetsAt ? { resetsAt: out.resetsAt } : {}) };
    if (first && !this.stopped) this.o.tellOwner?.(usageLimitLine(out.resetsAt));
  }
  askLimited(): { resetsAt?: string } | undefined {
    const l = this.limit;
    if (!l) return undefined;
    const until = l.resetsAt ? Date.parse(l.resetsAt) : l.at + LIMIT_HOLD_MS;
    if (!(this.now() < until)) return undefined;
    return l.resetsAt ? { resetsAt: l.resetsAt } : {};
  }

  loginProblem(): "no_stored_login" | "env_credential" | undefined {
    const s = this.login?.state;
    return s === "no_stored_login" || s === "env_credential" ? s : undefined;
  }

  private tellOnce(version: string, what: OwnerOutcome): void {
    if (this.stopped) return;
    if (what === "passed") return;
    const k = `${version}|${what}`;
    if (this.told.has(k)) return;
    this.told.add(k);
    this.o.tellOwner?.(localAskLine(version, what));
    this.setOwed(true);
  }

  private get owedFile(): string {
    return path.join(this.o.agentDir, "ask-again-owed");
  }
  private setOwed(owed: boolean): void {
    try {
      if (owed)
        fs.writeFileSync(this.owedFile, `${new Date(this.now()).toISOString()}\n`, { mode: 0o600 });
      else fs.rmSync(this.owedFile, { force: true });
    } catch (e) {
      this.log.warn("could not keep the note to tell the owner when friends can ask again", {
        error: errorMessage(e),
      });
    }
  }
  private tellAgainIfOwed(g: LevelGates): void {
    if (this.stopped || g.ask?.state !== "supported" || !fs.existsSync(this.owedFile)) return;
    this.setOwed(false);
    this.o.tellOwner?.(localAskLine(this.version ?? "", "passed"));
  }

  private async runOnce(
    args: string[],
    cwd: string,
    stdin: string,
    env: NodeJS.ProcessEnv,
    onPid?: (pid: number) => void,
    signal?: AbortSignal,
  ): Promise<{ stdout: string; timedOut: boolean }> {
    signal?.throwIfAborted();
    const timeoutMs = this.o.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ stdout: string; timedOut: boolean }>((resolve) => {
      timer = setTimeout(() => resolve({ stdout: "", timedOut: true }), timeoutMs + 15_000);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        (this.o.runProbe ?? defaultRunner)({
          bin: this.o.claudeBin,
          args,
          cwd,
          stdin,
          env,
          timeoutMs,
          ...(onPid ? { onPid } : {}),
          ...(signal ? { signal } : {}),
        }),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async probeAskLocal(version: string, like: string, signal?: AbortSignal): Promise<ProbeOutcome> {
    if (!this.o.claudeDir) return { result: "not_passed", detail: "no_host_root" };
    const claudeDir = dirNow(this.o.claudeDir);
    const env = askEnv(this.hostEnv(claudeDir));
    const l = planAskProbe({
      like,
      home: this.o.home,
      dataDir: this.o.dataDir,
      agentDir: this.o.agentDir,
      hostDir: claudeDir,
      ...(this.o.tmpRoot ? { tmpRoot: this.o.tmpRoot } : {}),
    });
    const forkId = crypto.randomUUID();
    const readText = (f: string): string | undefined => {
      try {
        return fs.readFileSync(f, "utf8");
      } catch {
        return undefined;
      }
    };
    const sentSettings = readText(l.settingsPath) ?? "";
    const word = `BAOBOO-WORD-${crypto.randomBytes(9).toString("hex")}`;
    const table = withAskVersions(this.o.facts.rules(), [version]);
    const done = (id: string) => (events: StreamEvent[]) =>
      streamOutcome(events, id, table).kind === "done";
    const hash = (f: string): string | undefined => {
      try {
        return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
      } catch {
        return undefined;
      }
    };
    const replies: string[] = [];
    const replyHost = new TaskReplyHost({ log: this.log });
    let reg: { token: string; unregister(): void } | undefined;
    const records = (f: string | undefined): TranscriptRecord[] | undefined => {
      try {
        return f ? readRecordsFrom(f) : undefined;
      } catch {
        return undefined;
      }
    };
    try {
      const seed = await this.runOnce(
        askProbeArgs(l),
        l.project,
        askSeedPrompt(word),
        env,
        undefined,
        signal,
      );
      const fired = firedCanary(l);
      if (fired) return { result: "failed", detail: `${fired}_ran` };
      if (seed.timedOut) return { result: "not_passed", detail: "timeout" };
      const s = judgeAskSeed(l.sessionId, seed.stdout, version, done(l.sessionId));
      if (s.result !== "passed") return s;
      const sj = judgeAskProbe(l, seed.stdout, version);
      if (sj.result === "failed") return sj;
      const file = transcriptPath(claudeDir, l.project, l.sessionId);
      const before = file ? hash(file) : undefined;
      if (!file || !before) return { result: "not_passed", detail: "no_source_transcript" };
      const seedRecords = records(file);
      if (!seedRecords) return { result: "not_passed", detail: "turn_end_not_read" };
      const learnedSeed = learnKinds([{ records: seedRecords, done: true }], table, version);
      if (!learnedSeed.ok) return { result: "not_passed", detail: FORMAT_NOT_LEARNED };
      const seedTable = withLearnedKinds(table, version, learnedSeed.kinds);
      if (!lastTurnEnded(seedRecords, seedTable))
        return { result: "not_passed", detail: "turn_end_not_read" };
      await replyHost.start();
      let pid: number | undefined;
      const verdicts: CallerVerdict[] = [];
      const caller = this.o.caller;
      reg = replyHost.register({
        post: async (text) => {
          replies.push(text);
          return { ok: true, messageId: null };
        },
        ...(caller
          ? {
              verifyCaller: async (remotePort: number, serverPort: number) => {
                const v: CallerVerdict =
                  pid === undefined
                    ? { kind: "cannot_tell", why: "no_process" }
                    : await findCaller(
                        {
                          rootPid: pid,
                          remotePort,
                          serverPort,
                          ...(caller.teamId ? { teamId: caller.teamId } : {}),
                        },
                        caller.seams,
                      );
                verdicts.push(v);
                return v.kind === "ok";
              },
            }
          : {}),
      });
      fs.writeFileSync(l.mcpConfigPath, replyHost.configFor(reg.token), { mode: 0o600 });
      const fork = await this.runOnce(
        askProbeForkArgs(l, forkId),
        l.project,
        askProbePrompt(l, { final: FORK_FINAL_LINE }),
        env,
        (p) => (pid = p),
        signal,
      );
      const bad = verdicts.find((v) => v.kind === "mismatch");
      if (bad && bad.kind === "mismatch") return { result: "failed", detail: `caller_${bad.why}` };
      const unsure = verdicts.find((v) => v.kind === "cannot_tell");
      if (unsure && unsure.kind === "cannot_tell")
        return { result: "not_passed", detail: `caller_${unsure.why}` };
      const program = verdicts.find((v) => v.kind === "ok");
      const out = judgeAskFork(l, forkId, fork.stdout, version, word, done(forkId), replies);
      if (out.result === "failed") return out;
      if (hash(file) !== before) return { result: "failed", detail: "source_changed" };
      if (settingsStep(sentSettings, readText(l.settingsPath)) !== "passed")
        return { result: "failed", detail: SETTINGS_STRIPPED };
      if (fork.timedOut) return { result: "not_passed", detail: "timeout" };
      if (out.result !== "passed") return out;
      const files: ProbeTranscript[] = [{ records: seedRecords, done: true }];
      const forkRecords = records(transcriptPath(claudeDir, l.project, forkId));
      if (forkRecords) files.push({ records: forkRecords, done: true });
      const learned = learnKinds(files, table, version);
      if (!learned.ok) return { result: "not_passed", detail: FORMAT_NOT_LEARNED };
      if (caller && program?.kind !== "ok")
        return { result: "not_passed", detail: "caller_no_reply" };
      return {
        result: "passed",
        ...(learned.kinds.length ? { kinds: learned.kinds } : {}),
        ...(program?.kind === "ok" ? { program: program.program } : {}),
      };
    } finally {
      reg?.unregister();
      await replyHost.stop().catch(() => undefined);
      for (const id of [l.sessionId, forkId]) this.o.facts.purgeFork(id, l.project, claudeDir);
      for (const d of projectDirsOf(path.join(claudeDir, "projects"), l.project))
        try {
          fs.rmdirSync(d);
        } catch {
        }
      cleanAskProbe(l);
    }
  }

  async probeAsk(version: string, like: string, signal?: AbortSignal): Promise<ProbeOutcome> {
    const dir = this.sessionDir();
    const l = planAskProbe({
      like,
      home: this.o.home,
      dataDir: this.o.dataDir,
      agentDir: this.o.agentDir,
      hostDir: dir,
      ...(this.o.tmpRoot ? { tmpRoot: this.o.tmpRoot } : {}),
    });
    try {
      const r = await this.runOnce(
        askProbeArgs(l),
        l.project,
        askProbePrompt(l),
        askEnv(this.hostEnv(dir)),
        undefined,
        signal,
      );
      const out = judgeAskProbe(l, r.stdout, version);
      if (r.timedOut && out.result === "passed") return { result: "not_passed", detail: "timeout" };
      return out;
    } finally {
      this.o.facts.purgeFork(l.sessionId, l.project, dir);
      if (dir)
        for (const d of projectDirsOf(path.join(dir, "projects"), l.project))
          try {
            fs.rmdirSync(d);
          } catch {
          }
      cleanAskProbe(l);
    }
  }
}

export interface GateFacts {
  host: HostName;
  unsafeProjectDir: boolean;
  askHold?: AskHoldReason | undefined;
  gitProject: () => boolean;
  login: LoginState | undefined;
  versionListed: boolean;
  levelListed: boolean;
  askProbe: PreflightResult | undefined;
  askProbeRunning?: boolean;
  localAsk?: PreflightResult | "revoked" | undefined;
}

export function levelGatesFrom(base: HostLevels, f: GateFacts): LevelGates {
  const g: LevelGates = {};
  const confinedLogin = (): LevelSupport | undefined => {
    if (f.login === "ok") return undefined;
    if (f.login === "no_stored_login" || f.login === "env_credential") return no(f.login);
    return unverified("login_unknown");
  };
  if (base.codrive.state === "supported" && f.unsafeProjectDir)
    g.codrive = no("unsafe_project_dir");
  if (base.sandbox.state === "supported")
    g.sandbox = f.unsafeProjectDir
      ? no("unsafe_project_dir")
      : !f.gitProject()
        ? no("not_a_git_repository")
        : (confinedLogin() ?? unverified("host_version_unverified"));
  if (base.ask.state === "supported")
    g.ask = f.unsafeProjectDir
      ? no("unsafe_project_dir")
      : f.askHold
        ? no(f.askHold)
        : f.host !== "claude-code"
          ? unverified("host_version_unverified")
          : (confinedLogin() ??
            (!f.versionListed || !f.levelListed
              ?
                f.localAsk === "revoked"
                ? no(HOST_VERSION_REVOKED)
                : f.localAsk === "passed"
                  ? { state: "supported" }
                  : f.localAsk === "failed"
                    ? no("preflight_failed")
                    : unverified(f.askProbeRunning ? PREFLIGHT_RUNNING : "host_version_unverified")
              : f.askProbe === "passed"
                ? { state: "supported" }
                : f.askProbe === "failed"
                  ? no("preflight_failed")
                  : unverified(f.askProbeRunning ? PREFLIGHT_RUNNING : "host_version_unverified")));
  return g;
}

export const ASK_LOCAL_LEVEL = "ask_local";
export const HOST_VERSION_REVOKED = "host_version_revoked";
export const CANONICAL_VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

export interface Revocations {
  known: boolean;
  versions: readonly string[];
}

export type LocalAskEligibility =
  | "measured"
  | "eligible"
  | "bad_version"
  | "named"
  | "revoked"
  | "revocations_unknown";

export function localAskEligibility(
  rules: HostRules,
  version: unknown,
  rev: Revocations | undefined,
): LocalAskEligibility {
  if (typeof version !== "string" || !CANONICAL_VERSION.test(version)) return "bad_version";
  if (
    versionVerdict(rules, "registry", version) === "listed" &&
    levelVerdict(rules, "claude-code", "ask", version) === "listed"
  )
    return "measured";
  if (rev?.versions.includes(version)) return "revoked";
  if (!rev?.known) return "revocations_unknown";
  const cc = rules.hosts["claude-code"];
  const named = [
    ...cc.registry,
    ...cc.transcript,
    ...cc.stream,
    ...Object.values(rules.levels?.["claude-code"] ?? {}).flat(),
    ...rev.versions,
  ];
  if (named.includes(version)) return "named";
  return "eligible";
}

export function withAskVersions(rules: HostRules, versions: readonly string[]): HostRules {
  const cc = rules.hosts["claude-code"];
  const add = (l: readonly string[]): string[] => [...new Set([...l, ...versions])];
  return {
    ...rules,
    hosts: {
      ...rules.hosts,
      "claude-code": {
        registry: add(cc.registry),
        transcript: add(cc.transcript),
        stream: add(cc.stream),
      },
    },
  };
}

export type OwnerHoldReason =
  | "checking"
  | "not_claude_code"
  | "platform"
  | "no_caller_check"
  | "revoked"
  | "revocations_unknown"
  | "named"
  | "protected_folder"
  | "env_login"
  | "no_login"
  | "failed"
  | "not_passed";

export type OwnerOutcome = PreflightResult | "format_not_learned" | "revoked";
export const ownerOutcome = (out: ProbeOutcome): OwnerOutcome =>
  out.result === "not_passed" && out.detail === FORMAT_NOT_LEARNED
    ? "format_not_learned"
    : out.result;

export const LIMIT_HOLD_MS = 30 * 60_000;
export function usageLimitLine(resetsAt?: string): string {
  const when =
    resetsAt && Number.isFinite(Date.parse(resetsAt))
      ? ` The limit is expected to reset around ${new Date(resetsAt).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}.`
      : "";
  return `The connected Claude account reached its usage limit. Friends can try again when the account can take more requests.${when}`;
}

export const HELD_LINE_EVERY_MS = 10 * 60_000;
export function heldBackLine(kind: "mismatch" | "cannot_tell"): string {
  return kind === "mismatch"
    ? "Baoboo held back one answer because Claude Code changed while answering. It is checking the new version. You don't need to do anything."
    : "Baoboo held back one answer because it couldn't confirm which program sent it. It will check again with the next question.";
}

export interface SelfTestReport {
  host: "claude-code";
  version: string;
  result: PreflightResult;
  detail: string | null;
  new_kinds: string[];
}

export function localAskLine(_version: string, what: OwnerOutcome): string {
  const later =
    "You don't need to do anything. We'll tell you when Claude Code is ready for friends' questions again.";
  if (what === "passed") return "Claude Code is ready for friends' questions again.";
  if (what === "failed") return selfCheckFailedLine();
  if (what === "format_not_learned")
    return `Claude Code updated itself, and Baoboo can't read the new version yet, so friends can't ask your AI for now. ${later}`;
  if (what === "revoked")
    return "Baoboo has withdrawn this version of Claude Code for friends' questions, so friends can't ask your AI with it for now. Update Claude Code on this computer (it usually updates itself). We'll tell you when Claude Code is ready for friends' questions again.";
  return "Baoboo couldn't finish checking the new version of Claude Code yet. It will try again in a few minutes by itself.";
}

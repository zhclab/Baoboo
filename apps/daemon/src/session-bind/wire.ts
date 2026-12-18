// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { versionVerdict } from "./host-rules.js";
import path from "node:path";
import { pairedAiName } from "../core/paired-name.js";
import { HostCheckReporter, fromSelfTest } from "../tasks/host-check-report.js";
import { testOnlyEnv } from "../core/buildflags.js";
import { ClaudeCodeHost, defaultClaudeDir } from "./claude-host.js";
import { CodexHost } from "./codex-host.js";
import { codexCodriveWiring } from "./codex-wiring.js";
import { BindingDispatcher } from "./dispatcher.js";
import { grantStoreFor } from "./grants-store.js";
import { connectLevelGates } from "./grants-gate.js";
import { StoreRelay } from "./relay.js";
import { makeNotify, type NotifyFn, type RosterChannel } from "./roster-sync.js";
import type { AgentContext } from "../core/agent-context.js";
import type { HeadlessWakeExecutor } from "../headless/executor.js";
import type { SessionHost } from "./types.js";
import { claimsFor } from "../core/session-claims.js";
import type { SessionClaimsGate } from "./dispatcher.js";
import { readAiSource } from "../core/identity-io.js";
import { pauseIsSwitch, readPause } from "../core/identity.js";
import { lastTurnEnded } from "./turns.js";
import { noteUnlistedVersion } from "../core/unlisted-versions.js";
const NOTE_VERSION_EVERY_MS = 5 * 60_000;
import { TaskEngine } from "../tasks/engine.js";
import { CodexHostFacts } from "../tasks/codex-facts.js";
import { codexHomeDir, type DirSource } from "../core/host-config.js";
import { ClaudeHostFacts } from "../tasks/host-facts.js";
import { BindStore, type BindingRecord } from "./bind-store.js";
import { Approvals } from "../tasks/approvals.js";
import { helperApprovalChannel, type ApprovalChannel } from "./grants-approve.js";
import { DEFAULT_CAPABILITIES } from "../core/realtime.js";
import fs from "node:fs";
import { hostContext } from "../core/host-paths.js";
import { claudeProgramResolved } from "../commands/claude-bin.js";
import { LevelChecks } from "../tasks/preflight/checks.js";
import { systemCallerSeams } from "../tasks/preflight/caller.js";

const realOr = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

export function sessionClaimsGate(
  home: string,
  actorId: string,
  claudeDir?: DirSource,
): SessionClaimsGate {
  const claims = claimsFor(home, { claudeDir });
  const ai = actorId.toLowerCase();
  const key = (b: { host: string; nativeSessionId: string }) => ({
    host: b.host,
    sessionId: b.nativeSessionId,
  });
  const unavailable = (e: unknown): boolean => e instanceof Error && e.name === "ClaimsUnavailable";
  return {
    confirm: (b) => claims.whenLocked(() => confirm(b)),
    admit: (b) => claims.whenLocked(() => admit(b)),
    release: (b) => claims.whenLocked(() => release(b)).catch(() => undefined),
  };
  function confirm(
    b: BindingRecord,
  ): { ok: true } | { ok: false; message: string } | { ok: "unavailable"; message: string } {
    {
      try {
        const r = claims.confirm(ai, key(b));
        return r.ok
          ? r
          : {
              ok: false,
              message:
                "Not shared: this conversation is already shared (or waiting to be shared) as another of your AIs on this computer, and a conversation can be only one AI. Stop sharing it for that AI in the Baoboo app, then share it again.",
            };
      } catch (e) {
        if (!unavailable(e)) throw e;
        return {
          ok: "unavailable",
          message:
            "Sharing is confirmed and will take effect in a moment: Baoboo is waiting for another program on this computer to finish a sharing change. Nothing to do.",
        };
      }
    }
  }
  function admit(b: BindingRecord): "yes" | "no" | "unavailable" {
    {
      try {
        const h = claims.holder(key(b));
        if (h?.ai === ai && h.state === "confirmed") return "yes";
        return claims.adopt(ai, key(b)).ok ? "yes" : "no";
      } catch (e) {
        if (!unavailable(e)) throw e;
        return "unavailable";
      }
    }
  }
  function release(b: BindingRecord): void {
    try {
      if (b.confirmed) claims.drop(ai, key(b));
      else claims.release(ai, key(b));
    } catch {
    }
  }
}

export function createBindingDispatcher(o: {
  ctx: AgentContext;
  headless?: HeadlessWakeExecutor;
  env?: NodeJS.ProcessEnv;
  agentCliIsCodex: boolean;
  platform?: NodeJS.Platform;
  rosterChannel?: RosterChannel;
  notify?: NotifyFn;
  out?: (l: string) => void;
  approvalChannel?: ApprovalChannel;
  wired?: (w: {
    facts: ClaudeHostFacts;
    codexFacts: CodexHostFacts;
    claudeDir: () => string;
    codexHome: () => string;
  }) => void;
}): BindingDispatcher | undefined {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  if (platform === "win32") return undefined;
  const ownClaudeDir = defaultClaudeDir(env);
  const ownCodexHome = codexHomeDir(env);
  const bs = new BindStore(o.ctx.store);
  const sessionDir = (codex: boolean): string | undefined => {
    const b = bs.getBinding();
    return b?.hostDir && (b.host === "codex") === codex ? b.hostDir : undefined;
  };
  const claudeDir = (): string => sessionDir(false) ?? ownClaudeDir;
  const desktopResume = testOnlyEnv(env, "BAOBOO_BIND_DESKTOP_RESUME") === "1";
  const relay = new StoreRelay(o.ctx.store);
  const grantStore = grantStoreFor(o.ctx);
  const claims = sessionClaimsGate(o.ctx.cfgStore.paths.home, o.ctx.agent.actor_id, claudeDir);
  const claudeBin = claudeProgramResolved(o.ctx.agent, process.env);
  const facts = new ClaudeHostFacts({
    claudeDir,
    claudeBin,
    dataDir: o.ctx.cfgStore.paths.home,
    env,
  });
  const codexHome = (): string => sessionDir(true) ?? ownCodexHome;
  const codexBin = o.agentCliIsCodex ? (o.ctx.agent.cli_bin ?? "codex") : "codex";
  const codexFacts = new CodexHostFacts({
    codexHome,
    codexBin,
    dataDir: o.ctx.cfgStore.paths.home,
    env,
  });
  o.wired?.({ facts, codexFacts, claudeDir, codexHome });
  const askForFriends = testOnlyEnv(env, "BAOBOO_TEST_ASK_FOR_FRIENDS") === "1" ? true : undefined;
  const notify = o.notify ?? makeNotify(o.out ?? (() => undefined), { env, platform });
  const hostChecks = new HostCheckReporter({
    api: o.ctx.runtime.api,
    store: o.ctx.runtime.store,
    log: o.ctx.log,
  });
  const levels = new LevelChecks({
    platform,
    ...(askForFriends ? { askForFriends } : {}),
    claudeBin,
    claudeDir,
    env,
    home: realOr(hostContext().home),
    dataDir: realOr(o.ctx.cfgStore.paths.home),
    agentDir: realOr(o.ctx.dir),
    cacheFile: path.join(o.ctx.cfgStore.paths.home, "preflight.json"),
    facts,
    log: o.ctx.log,
    onChange: () => void approvals.levelsChanged(),
    tellOwner: (line) => notify("Baoboo", line),
    versionRead: (v) => void noteUnlistedVersion(o.ctx.cfgStore.paths.home, v, facts.rules()),
    report: (r) =>
      void hostChecks.report(fromSelfTest({ ...r, revocations: facts.revocations?.() })),
    ...(platform === "darwin" && testOnlyEnv(env, "BAOBOO_TEST_ANY_CALLER") !== "1"
      ? { caller: { seams: systemCallerSeams(platform) } }
      : {}),
  });
  const approvals = new Approvals({
    rt: o.ctx.runtime,
    grants: () => grantStore,
    binding: () => bs.getBinding(),
    deviceKey: o.ctx.deviceKey,
    deviceId: o.ctx.agent.device_id,
    pairedOwner: () => o.ctx.agent.owner,
    pairedAiName: () => pairedAiName(o.ctx.store),
    tellOwner: (line) => notify("Baoboo", line),
    keyDir: o.ctx.dir,
    windowsFile: path.join(o.ctx.cfgStore.paths.home, "approval-windows.json"),
    claims: (b) => claims.admit(b),
    channel: () =>
      o.approvalChannel ??
      (platform === "darwin" ? helperApprovalChannel({ env, platform }) : undefined),
    declared: DEFAULT_CAPABILITIES,
    ownerId: () => grantStore.read().top?.owner_id,
    hostVersion: () => facts.hostVersion(),
    askSupported: () => tasks.askSupportedNow(),
    askChecking: () => tasks.askCheckingNow(),
    pendingChanges: () => tasks.sandbox.pendingForIndex(),
    levels,
    ...(askForFriends ? { askForFriends } : {}),
    platform,
    log: o.ctx.log,
    env,
  });
  const tasks = new TaskEngine({
    concurrentAsk: true,
    rt: o.ctx.runtime,
    grants: () => grantStore,
    binding: () => bs.getBinding(),
    facts,
    codexFacts,
    codexFeatureCheck: () => codexFacts.featuresOk(),
    codexBin,
    codexHome,
    ...(askForFriends ? { askForFriends } : {}),
    levels,
    onGrantNeeded: (w) => approvals.firstGrant(w),
    grantMayReopen: (w): boolean => approvals.mayReopen(w.senderId),
    tellOwner: (line) => notify("Baoboo", line),
    ownerDeclined: (id: string): boolean => approvals.declinedRecently(id),
    claims: (b) => claims.admit(b),
    sourcePaused: () => readAiSource(o.ctx).pause !== undefined,
    sourceSwitched: (b) => pauseIsSwitch(readPause(o.ctx.dir), b),
    liveInFlight: () => {
      const b = bs.getBinding();
      const r = b ? bs.openFor(b.nativeSessionId) : undefined;
      return !!r && r.kind === "live" && (r.state === "injecting" || r.state === "injected");
    },
    platform,
    claudeBin,
    agentDir: o.ctx.dir,
    env,
    model: o.ctx.agent.model,
    deviceKey: o.ctx.deviceKey,
    dataDir: o.ctx.cfgStore.paths.home,
    ownerId: () => grantStore.read().top?.owner_id,
    onChangesUpdated: () => void approvals.reportIndex(),
    log: o.ctx.log,
  });
  connectLevelGates([grantStore, o.ctx.runtime.grantStore], levels, () => bs.getBinding());
  tasks.recover();
  const levelTarget = () => {
    const b = bs.getBinding();
    if (!b?.confirmed || b.stopped) return undefined;
    const host =
      b.host === "codex" ? "codex" : b.host === "claude-desktop" ? "claude-desktop" : "claude-code";
    return { host, workdir: b.workdir } as const;
  };
  levels.start(levelTarget);
  const ownerTableFor = (workdir: string, host: string | undefined) =>
    host !== "codex" && host !== "claude-desktop"
      ? levels.ownerTable({ host: "claude-code", workdir })
      : undefined;
  const ownerRules = (workdir: string, host: string | undefined) =>
    ownerTableFor(workdir, host) ?? facts.rules();
  const ownerAdmitRules = (workdir: string, host: string | undefined) =>
    (host !== "codex" && host !== "claude-desktop"
      ? levels.ownerAdmitTable({ host: "claude-code", workdir })
      : undefined) ?? facts.rules();
  o.ctx.runtime.askOpenHere = () => levels.askOpenNow(levelTarget());
  o.ctx.runtime.readinessAdmitsHere = (v) => levels.readinessAdmits(levelTarget(), v);
  const noteTimer = setInterval(() => {
    const t = levelTarget();
    if (t?.host !== "claude-code") return;
    void facts
      .hostVersion()
      .then((v) => noteUnlistedVersion(o.ctx.cfgStore.paths.home, v, facts.rules()))
      .catch(() => undefined);
  }, NOTE_VERSION_EVERY_MS);
  noteTimer.unref?.();
  return new BindingDispatcher({
    rt: o.ctx.runtime,
    home: o.ctx.cfgStore.paths.home,
    askCeiling: () => {
      try {
        return o.ctx.cfgStore.load().agents.find((a) => a.device_id === o.ctx.agent.device_id)
          ?.ask_concurrent;
      } catch {
        return undefined;
      }
    },
    kill: o.ctx.kill,
    ownPublicKey: o.ctx.deviceKey.publicKeyB64,
    deviceKey: o.ctx.deviceKey,
    rosterChannel: o.rosterChannel,
    pairedAiName: () => pairedAiName(o.ctx.store),
    agent: o.ctx.agent,
    notify,
    resumeCli: o.headless?.cli,
    cancelResume: o.headless ? (id) => o.headless!.cancel(id) : undefined,
    requireRoster: testOnlyEnv(env, "BAOBOO_BIND_REQUIRE_ROSTER") !== "0",
    grantStore,
    sourcePaused: () => readAiSource(o.ctx).pause !== undefined,
    onStop: () => clearInterval(noteTimer),
    uncheckedVersion: (v) => void noteUnlistedVersion(o.ctx.cfgStore.paths.home, v, facts.rules()),
    turnEnded: (sessionId, workdir, owner) => {
      const recs = facts.records(sessionId, workdir);
      return (
        recs !== null &&
        lastTurnEnded(recs, owner ? ownerRules(workdir, bs.getBinding()?.host) : facts.rules())
      );
    },
    locallyAdmitted: (v) => {
      const b = bs.getBinding();
      if (!b || !ownerTableFor(b.workdir, b.host)) return false;
      return v === undefined || versionVerdict(facts.rules(), "registry", v) !== "listed";
    },
    uncheckedWhy: () => levels.ownerHoldReason(levelTarget()),
    sessionClaims: claims,
    tasks,
    approvals,
    pairedAiIds: () => o.ctx.cfgStore.load().agents.map((a) => a.actor_id),
    resume: o.headless ? (wake, ext) => o.headless!.execute(wake, ext) : undefined,
    makeHost: (b, resumeRunner, mk): SessionHost =>
      b.host === "codex"
        ? new CodexHost({
            binding: b,
            platform,
            resumeRunner,
            codexHome: b.hostDir ?? codexHome(),
            codrive: codexCodriveWiring({
              codexHome: b.hostDir ?? codexHome(),
              threadId: b.nativeSessionId,
            }),
          })
        : new ClaudeCodeHost({
            binding: b,
            relay,
            claudeDir: claudeDir(),
            platform,
            desktopResumeEnabled: desktopResume,
            resumeRunner,
            rules: mk?.owner ? () => ownerRules(b.workdir, b.host) : () => facts.rules(),
            admitRules: mk?.owner ? () => ownerAdmitRules(b.workdir, b.host) : () => facts.rules(),
          }),
  });
}

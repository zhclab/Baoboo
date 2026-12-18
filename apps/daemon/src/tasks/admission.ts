// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { BudgetPreset, GrantLevel, HostLevels, LevelSupport } from "@baoboo/protocol";
import { OWNER_ALLOW_WAIT_MS } from "@baoboo/protocol";
import { offeredOnly } from "./levels-offered.js";
import { LEGACY_OWNER_RUNS_UNTIL_PL10 } from "../adapters/policy.js";
import type { GrantEvaluation } from "../session-bind/grants-eval.js";
import type { HostRules } from "../session-bind/host-rules.js";
import { WAIT_BOUND_MS, decideLane, type LaneDecision } from "../session-bind/lanes.js";
import { wirePhase, type MaStatus, type Presence } from "../session-bind/presence.js";
import { codexLevels } from "./codex-task.js";

export const GRANT_WAIT_MS = OWNER_ALLOW_WAIT_MS;

export type BudgetVerdict =
  | { ok: true }
  | {
      ok: false;
      reason: "budget_tasks" | "budget_usage" | "ai_hourly" | "ai_daily" | "relay_steps";
    };

export type HostName = "claude-code" | "claude-desktop" | "codex";

export interface AdmissionFacts {
  fromPinnedOwner: boolean;
  grantStore: "missing" | "ok" | "damaged" | "rolled_back";
  ruleUnknown?: boolean;
  claims: "yes" | "no" | "unavailable";
  sourcePaused: boolean;
  sourceSwitched?: boolean;
  forkPointReady?: boolean;
  forkFormatNotMeasured?: boolean;
  grant: GrantEvaluation;
  budget: BudgetVerdict;
  host: HostName;
  hostVersion: string | undefined;
  rules: HostRules;
  askRules?: HostRules | undefined;
  presence: Presence;
  atCheckpoint: boolean;
  liveInFlight: boolean;
  liveAllowed: boolean;
  resumeAllowed: boolean;
  askSupported?: boolean;
  askHold?: string | undefined;
  askHostProblem?: "preflight_failed" | "host_version_revoked" | undefined;
  askLimit?: boolean;
  askLogin?: "no_stored_login" | "env_credential";
  sandboxSupported?: boolean;
  levelChecking?: boolean;
  askVersionListed?: boolean;
  otherLevelsOff?: boolean;
  waitedMs: number;
  waitBoundMs?: number;
  ownerDeclined?: boolean;
  legacyOwnerRuns?: boolean;
}

export interface WireStatus {
  phase: string;
  reason: string | null;
}

export type Admission =
  | { kind: "legacy"; why: "owner" | "no_grant_store" }
  | {
      kind: "run";
      lane: "fork" | "live" | "resume";
      level: GrantLevel;
      budget: BudgetPreset;
      charged: string[];
      grants: Array<{ grant_id: string; rev: number }>;
      cell?: string;
      reportVersion?: string;
    }
  | { kind: "hold"; reason: string; status: WireStatus; cell?: string; reportVersion?: string }
  | {
      kind: "refuse";
      reason: string;
      status: WireStatus;
      delivery: "dropped" | "held" | "unsupported" | "disconnected" | "unfinished";
      cell?: string;
      reportVersion?: string;
    };

export const ASK_FOR_FRIENDS = true;

export const CODEX_ASK_FOR_FRIENDS = false;

export const SANDBOX_FOR_FRIENDS = false;

export const CLAUDE_SANDBOX_MEASURED: readonly string[] = [];

export interface CodriveMeasurement {
  host: HostName;
  platform: NodeJS.Platform;
  version: string;
  evidence: string;
}
export const CODRIVE_MEASURED: readonly CodriveMeasurement[] = [];
export const CODRIVE_UNMEASURED = "codrive_unmeasured";

export { levelOffered, offerLevelsForTests, offeredOnly } from "./levels-offered.js";

export function levelNotOfferedText(level: GrantLevel): string {
  return level === "codrive"
    ? "Co-drive isn't available on this AI. Choose Ask if it's available. If it's blocked, check the AI's page. If the page shows no reason, run baoboo doctor on the AI's computer."
    : "Sandbox isn't available on this AI. Choose Ask if it's available. If it's blocked, check the AI's page. If the page shows no reason, run baoboo doctor on the AI's computer.";
}

export function codriveSupport(
  host: HostName,
  platform: NodeJS.Platform,
  hostVersion: string | undefined,
  table: readonly CodriveMeasurement[] = CODRIVE_MEASURED,
): HostLevels["codrive"] {
  if (host === "codex") return { state: "unsupported", reason: "host_path_off" };
  const listed =
    typeof hostVersion === "string" &&
    table.some((m) => m.host === host && m.platform === platform && m.version === hostVersion);
  return listed ? { state: "supported" } : { state: "unsupported", reason: CODRIVE_UNMEASURED };
}

export interface CodexHostInput {
  version: string | undefined;
  measured?: Readonly<Record<"ask" | "sandbox", readonly string[]>>;
}

export function hostLevelsFor(
  host: HostName,
  platform: NodeJS.Platform,
  askForFriends: boolean = ASK_FOR_FRIENDS,
  hostVersion?: string | CodexHostInput,
  codriveTable: readonly CodriveMeasurement[] = CODRIVE_MEASURED,
  gates?: LevelGates,
  sandboxForFriends: boolean = SANDBOX_FOR_FRIENDS,
  claudeSandboxMeasured: readonly string[] = CLAUDE_SANDBOX_MEASURED,
): HostLevels {
  const no = (reason: string) => ({ state: "unsupported" as const, reason });
  if (platform !== "darwin")
    return { ask: no("platform"), sandbox: no("platform"), codrive: no("platform") };
  const codex = typeof hostVersion === "object" ? hostVersion : undefined;
  if (host === "codex") {
    const m = codexLevels(codex?.version, platform, codex?.measured);
    const ask =
      m.ask.state !== "supported" ? m.ask : askForFriends ? m.ask : no("not_available_yet");
    const sandbox =
      m.sandbox.state !== "supported"
        ? m.sandbox
        : sandboxForFriends
          ? m.sandbox
          : no("host_path_off");
    return applyLevelGates(offeredOnly({ ask, sandbox, codrive: no("host_path_off") }), gates);
  }
  const ask =
    host === "claude-code" && platform === "darwin"
      ? askForFriends
        ? { state: "supported" as const }
        : no("not_available_yet")
      : no(platform !== "darwin" ? "platform" : "host_path_off");
  const sandbox =
    host !== "claude-code" || !sandboxForFriends
      ? no("host_path_off")
      : typeof hostVersion === "string" && claudeSandboxMeasured.includes(hostVersion)
        ? { state: "supported" as const }
        : no("host_version_unverified");
  const codrive = codriveSupport(
    host,
    platform,
    typeof hostVersion === "string" ? hostVersion : undefined,
    codriveTable,
  );
  return applyLevelGates(offeredOnly({ ask, sandbox, codrive }), gates);
}

export type LevelGates = Partial<Record<GrantLevel, LevelSupport>>;

export interface LevelGateSource {
  current(t: { host: HostName; workdir: string; ownersOwn?: boolean } | undefined): LevelGates;
  check(
    t: { host: HostName; workdir: string; ownersOwn?: boolean } | undefined,
  ): Promise<LevelGates>;
  stop?(): void;
  askTable?(
    t: { host: HostName; workdir: string } | undefined,
    sourceVersions?: readonly string[],
  ): HostRules | undefined;
  admittedRun?(
    t: { host: HostName; workdir: string } | undefined,
  ): { version: string; key?: string } | undefined;
  runVersion?(
    t: { host: HostName; workdir: string } | undefined,
    reported: string | undefined,
    admitted: { version: string; key?: string } | undefined,
  ): boolean;
  askHostProblem?(
    t: { host: HostName; workdir: string } | undefined,
  ): AdmissionFacts["askHostProblem"];
  askLimited?(): { resetsAt?: string } | undefined;
  loginProblem?(): "no_stored_login" | "env_credential" | undefined;
  replyCheck?(
    t: { host: HostName; workdir: string } | undefined,
  ):
    | ((pid: number | undefined, remotePort: number, serverPort: number) => Promise<boolean>)
    | undefined;
}

export function applyLevelGates(base: HostLevels, gates: LevelGates | undefined): HostLevels {
  if (!gates) return base;
  const one = (l: GrantLevel): LevelSupport => {
    const b = base[l];
    const g = Object.hasOwn(gates, l) ? gates[l] : undefined;
    if (b.state !== "supported" || !g || g.state === "supported") return b;
    return g.state === "unverified"
      ? { state: "unverified", ...(g.reason ? { reason: g.reason } : {}) }
      : { state: "unsupported", ...(g.reason ? { reason: g.reason } : {}) };
  };
  return { ask: one("ask"), sandbox: one("sandbox"), codrive: one("codrive") };
}

const refuse = (
  reason: string,
  status: WireStatus,
  delivery: "dropped" | "held" | "unsupported" | "disconnected" | "unfinished" = "dropped",
): Admission => ({ kind: "refuse", reason, status, delivery });
const hold = (reason: string, status: WireStatus): Admission => ({ kind: "hold", reason, status });

export function laneWire(s: MaStatus): WireStatus {
  const w = wirePhase(s);
  if (w.phase === "stopped") return { phase: "unreachable", reason: w.reason };
  if (w.phase === "done") return { phase: "error", reason: w.reason };
  return w;
}

const ENDING_PHASES: ReadonlySet<string> = new Set([
  "unreachable",
  "error",
  "provider_limit",
  "limit_reached",
  "stopped",
  "done",
]);
export function holdWire(s: WireStatus): WireStatus {
  return ENDING_PHASES.has(s.phase) ? { phase: "queued", reason: s.reason } : s;
}

export function decideAdmission(f: AdmissionFacts): Admission {
  const bounded = f.waitedMs >= (f.waitBoundMs ?? WAIT_BOUND_MS);
  if (f.claims === "no")
    return refuse("source_conflict", { phase: "unreachable", reason: "source_conflict" });
  if (f.claims === "unavailable")
    return bounded
      ? refuse(
          "cannot_check_sharing",
          { phase: "unreachable", reason: "cannot_check_sharing" },
          "held",
        )
      : hold("checking_sharing", { phase: "queued", reason: "checking_sharing" });

  const ownerPath = f.fromPinnedOwner && (f.legacyOwnerRuns ?? LEGACY_OWNER_RUNS_UNTIL_PL10);
  if (ownerPath && !f.sourcePaused) return { kind: "legacy", why: "owner" };

  const askAfterSwitch =
    f.sourceSwitched === true && f.forkPointReady === true && f.grant.ok && f.grant.level === "ask";
  if (f.sourcePaused && !askAfterSwitch)
    return bounded
      ? refuse("source_switched", { phase: "unreachable", reason: "source_switched" }, "held")
      :
        hold("source_switched", holdWire({ phase: "unreachable", reason: "source_switched" }));

  const g: AdmissionFacts["grant"] =
    f.grantStore === "ok" || !f.grant.ok
      ? f.grant
      : { ok: false, reason: "grant_store_unavailable", store_state: f.grantStore };
  if (!g.ok) {
    const notYet = { phase: "unreachable", reason: "not_available_yet" } as const;
    if (
      f.levelChecking &&
      (g.reason === "level_unsupported" || (g.reason === "no_grant" && f.askSupported === false))
    )
      return bounded
        ? refuse(
            "level_unsupported",
            { phase: "unreachable", reason: "level_unsupported" },
            "unsupported",
          )
        : hold("preflight_running", {
            phase: "queued",
            reason: "starting",
          });
    if (f.askHold && (g.reason === "no_grant" || g.reason === "level_unsupported"))
      return refuse(f.askHold, { phase: "unreachable", reason: f.askHold }, "unsupported");
    if (
      f.askLimit &&
      f.askSupported === false &&
      (g.reason === "no_grant" || g.reason === "level_unsupported")
    )
      return refuse(
        "usage_exhausted",
        { phase: "provider_limit", reason: "usage_exhausted" },
        "unsupported",
      );
    if (
      f.askLogin &&
      f.askSupported === false &&
      (g.reason === "no_grant" || g.reason === "level_unsupported")
    ) {
      const why = f.askLogin === "env_credential" ? "token_only" : "claude_signed_out";
      const w = { phase: "unreachable", reason: why } as const;
      return bounded ? refuse(why, w, "unsupported") : hold(why, holdWire(w));
    }
    if (
      f.askHostProblem &&
      f.askSupported === false &&
      (g.reason === "no_grant" || g.reason === "level_unsupported")
    )
      return refuse(f.askHostProblem, { phase: "error", reason: f.askHostProblem }, "unsupported");
    if (g.reason === "no_grant" && f.askSupported === false)
      return refuse("not_available_yet", notYet, "unsupported");
    if (g.reason === "level_unsupported" && f.askSupported === false)
      return refuse("level_unsupported", notYet, "unsupported");
    if (g.reason === "no_grant" && f.ownerDeclined)
      return refuse("owner_declined", { phase: "unreachable", reason: "grant_needed" }, "held");
    if (g.reason === "grant_store_unavailable" && f.ruleUnknown === true)
      return f.waitedMs >= GRANT_WAIT_MS
        ? refuse(g.reason, { phase: "error", reason: null }, "unfinished")
        : hold(g.reason, { phase: "queued", reason: "checking_sharing" });
    if (g.reason === "no_grant" || g.reason === "grant_store_unavailable")
      return f.waitedMs >= GRANT_WAIT_MS
        ? refuse(g.reason, { phase: "unreachable", reason: "grant_needed" }, "held")
        : hold(g.reason, { phase: "waiting_roster", reason: "grant_needed" });
    if (g.reason === "level_unsupported" && f.askSupported !== false && f.otherLevelsOff === true)
      return refuse(
        "level_unsupported",
        { phase: "unreachable", reason: "level_not_available" },
        "unsupported",
      );
    if (g.reason === "level_unsupported")
      return refuse(
        "level_unsupported",
        { phase: "unreachable", reason: "level_unsupported" },
        "unsupported",
      );
    return refuse(g.reason, { phase: "unreachable", reason: "not_allowed" });
  }
  if (g.level === "sandbox" && f.sandboxSupported !== true)
    return refuse(
      "level_unsupported",
      { phase: "unreachable", reason: "level_unsupported" },
      "unsupported",
    );

  if (!f.budget.ok && (g.level !== "codrive" || f.budget.reason === "relay_steps")) {
    const reason =
      f.budget.reason === "budget_usage"
        ? "budget_usage"
        : f.budget.reason === "relay_steps"
          ? "relay_steps"
          : "budget_tasks";
    return refuse(f.budget.reason, { phase: "limit_reached", reason });
  }

  const d: LaneDecision = decideLane(f.presence, {
    host: f.host,
    hostVersion: f.hostVersion,
    rules: g.level === "codrive" ? f.rules : (f.askRules ?? f.rules),
    target: g.level === "codrive" ? "source" : "fork",
    liveAllowed: f.liveAllowed,
    resumeAllowed: f.resumeAllowed,
    liveInFlight: f.liveInFlight,
    atCheckpoint: f.atCheckpoint,
    forkPoint: g.level === "ask" && f.forkPointReady === true,
    forkFormatNotMeasured: g.level === "ask" && f.forkFormatNotMeasured === true,
    waitedMs: f.waitedMs,
  });
  const extra = {
    cell: d.cell,
    ...(d.reportVersion ? { reportVersion: d.reportVersion } : {}),
  };
  if (d.lane === "hold" && bounded)
    return {
      kind: "refuse",
      reason: d.status.reason ?? "busy",
      status: laneWire({ ...d.status, kind: "failed" }),
      delivery: "held",
      ...extra,
    };
  if (d.lane === "hold")
    return {
      kind: "hold",
      reason: d.status.reason ?? "busy",
      status: holdWire(laneWire(d.status)),
      ...extra,
    };
  if (d.lane === "refuse")
    return {
      kind: "refuse",
      reason: d.status.reason ?? "cannot_deliver",
      status: laneWire(d.status),
      delivery: "unsupported",
      ...extra,
    };
  const lane = g.level !== "codrive" ? "fork" : d.lane === "live" ? "live" : "resume";
  if (g.level !== "codrive" && d.lane !== "headless")
    return refuse(
      "level_unsupported",
      { phase: "unreachable", reason: "level_unsupported" },
      "unsupported",
    );
  return {
    kind: "run",
    lane,
    level: g.level,
    budget: g.budget,
    charged: g.charged_actors,
    grants: g.grants,
    ...extra,
  };
}

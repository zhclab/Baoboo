// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DELIVERY_LIMITS } from "@baoboo/protocol";
import { classifyHostFailure } from "../status/host-failure.js";
import { planLimitReport } from "../status/markers.js";
import { versionVerdict, type HostRules } from "./host-rules.js";
import {
  presenceStatus,
  status,
  waitCauseOf,
  type MaStatus,
  type MaStatusReason,
  type Presence,
} from "./presence.js";
import { turnDone, type AcceptOpts, type TurnScan } from "./turns.js";

export type Lane = "live" | "headless" | "hold" | "refuse";

export interface DeliveryContext {
  host: "claude-code" | "claude-desktop" | "codex";
  hostVersion: string | undefined;
  rules: HostRules;
  target: "source" | "fork";
  liveAllowed: boolean;
  resumeAllowed: boolean;
  liveInFlight: boolean;
  sourcePaused?: boolean;
  atCheckpoint?: boolean;
  forkPoint?: boolean;
  waitedMs?: number;
  forkFormatNotMeasured?: boolean;
}

export interface LaneDecision {
  lane: Lane;
  status: MaStatus;
  cell: `${PresenceClass}/${DeliveryClass}`;
  reportVersion?: string;
}

export const PRESENCE_CLASSES = [
  "open_starting",
  "open_idle",
  "open_busy",
  "open_shell",
  "open_waiting_prompt",
  "open_waiting_dialog",
  "open_waiting_other",
  "open_headless_run",
  "open_twice",
  "closed",
  "unknown",
  "unchecked_format",
  "unavailable",
] as const;
export type PresenceClass = (typeof PRESENCE_CLASSES)[number];

export const DELIVERY_CLASSES = [
  "paused",
  "unchecked_host",
  "unchecked_host_waited",
  "src_LRf",
  "src_LRF",
  "src_Lrf",
  "src_LrF",
  "src_lRf",
  "src_lRF",
  "src_lrf",
  "src_lrF",
  "fork_ckpt",
  "fork_nockpt",
  "fork_ckpt_waited",
  "fork_nockpt_waited",
  "codex_fork_wait",
  "codex_fork_waited",
  "fork_point",
  "codex_fork_point",
] as const;
export type DeliveryClass = (typeof DELIVERY_CLASSES)[number];

export function classifyPresence(p: Presence): PresenceClass {
  switch (p.state) {
    case "open":
      switch (p.activity) {
        case "starting":
          return "open_starting";
        case "idle":
          return "open_idle";
        case "busy":
          return "open_busy";
        case "shell":
          return "open_shell";
        case "headless_run":
          return "open_headless_run";
        case "waiting": {
          const cause = p.waitCause ?? waitCauseOf(p.waitingFor);
          return cause === "permission_prompt"
            ? "open_waiting_prompt"
            : cause === "dialog"
              ? "open_waiting_dialog"
              : "open_waiting_other";
        }
      }
      break;
    case "open_twice":
      return "open_twice";
    case "closed":
      return "closed";
    case "unknown":
      return p.why === "unchecked_version" || p.why === "nonconforming"
        ? "unchecked_format"
        : "unknown";
    case "unavailable":
      return "unavailable";
  }
  return "unknown";
}

export const WAIT_BOUND_MS = DELIVERY_LIMITS.unchecked_version_wait_ms;

export function classifyDelivery(c: DeliveryContext): DeliveryClass {
  if (c.sourcePaused) return "paused";
  const waited = (c.waitedMs ?? 0) >= WAIT_BOUND_MS;
  if (c.host !== "codex" && versionVerdict(c.rules, "registry", c.hostVersion) === "unchecked")
    return waited ? "unchecked_host_waited" : "unchecked_host";
  if (c.target === "fork") {
    if (c.forkPoint === true) return c.host === "codex" ? "codex_fork_point" : "fork_point";
    if (c.host === "codex") return waited ? "codex_fork_waited" : "codex_fork_wait";
    if (c.atCheckpoint === true) return waited ? "fork_ckpt_waited" : "fork_ckpt";
    return waited ? "fork_nockpt_waited" : "fork_nockpt";
  }
  return `src_${c.liveAllowed ? "L" : "l"}${c.resumeAllowed ? "R" : "r"}${c.liveInFlight ? "F" : "f"}` as DeliveryClass;
}

const TABLE_ROWS: Record<PresenceClass, string> = {
  open_starting: "        R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   h   h",
  open_idle: "            R  h  R   L   h   L   h   h   h   h   h   H   h   H   R   h   R   H   H",
  open_busy: "            R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   H   H",
  open_shell: "           R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   H   h",
  open_waiting_prompt: "  R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   H   h",
  open_waiting_dialog: "  R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   H   h",
  open_waiting_other: "   R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   h   h",
  open_headless_run: "    R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   h   h",
  open_twice: "           R  h  R   R   R   R   R   R   R   R   R   h   h   R   R   h   R   H   h",
  closed: "               R  h  R   H   h   R   R   H   h   R   R   H   h   H   R   H   H   H   H",
  unknown: "              R  h  R   R   R   R   R   R   R   R   R   h   h   R   R   h   R   H   H",
  unchecked_format: "     R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   h   h",
  unavailable: "          R  h  R   h   h   h   h   h   h   h   h   h   h   R   R   h   R   h   h",
};
const LETTER: Record<string, Lane> = { L: "live", H: "headless", h: "hold", R: "refuse" };

export const LANE_TABLE: Readonly<Record<PresenceClass, Readonly<Record<DeliveryClass, Lane>>>> =
  Object.fromEntries(
    PRESENCE_CLASSES.map((pc) => {
      const cells = TABLE_ROWS[pc].trim().split(/\s+/);
      if (cells.length !== DELIVERY_CLASSES.length)
        throw new Error(`lane table row ${pc} has ${cells.length} cells`);
      return [
        pc,
        Object.fromEntries(
          DELIVERY_CLASSES.map((dc, i) => {
            const lane = LETTER[cells[i]!];
            if (!lane) throw new Error(`lane table cell ${pc}/${dc}: ${cells[i]}`);
            return [dc, lane];
          }),
        ),
      ];
    }),
  ) as Record<PresenceClass, Record<DeliveryClass, Lane>>;

export const OWNER_ACTIONS_UNCHECKED = ["wait_for_checked_version"] as const;

function cellStatus(
  lane: Lane,
  p: Presence,
  pc: PresenceClass,
  dc: DeliveryClass,
  formatNotMeasured = false,
): MaStatus {
  if (lane === "live" || lane === "headless") return status("working");
  if (dc === "paused") return status("waiting_for_owner", "source_switched");
  const fail = lane === "refuse";
  const k = (reason: MaStatusReason): MaStatus =>
    status(fail ? "failed" : "waiting_for_owner", reason);
  const unchecked = (): MaStatus => ({
    ...k("host_unchecked"),
    ownerActions: OWNER_ACTIONS_UNCHECKED,
  });
  if (dc === "unchecked_host" || dc === "unchecked_host_waited") return unchecked();
  if (pc === "unchecked_format")
    return p.state === "unknown" && p.why === "unchecked_version"
      ? unchecked()
      : k("format_not_measured");
  if (pc === "unavailable")
    return fail ? status("failed", "session_state_unknown") : presenceStatus(p);
  if (pc === "unknown")
    return k(
      p.state === "unknown" && p.why === "host_app_open"
        ? "host_app_open"
        : "session_state_unknown",
    );
  if (pc === "open_twice") return k("open_twice");
  if (formatNotMeasured && dc.startsWith("fork_")) return k("format_not_measured");
  if (dc === "codex_fork_waited") return status("failed", "session_state_unknown");
  if (dc === "fork_ckpt_waited" || dc === "fork_nockpt_waited")
    return status("failed", pc === "closed" ? "closed_no_finished_turn" : "no_checkpoint");
  if (pc === "closed") {
    if (fail) return status("failed", "cannot_resume");
    if (dc.endsWith("F")) return k("earlier_message");
    return k("closed_no_finished_turn");
  }
  if (pc === "open_busy" || pc === "open_shell") return k("busy");
  if (pc === "open_idle") return dc.endsWith("F") ? k("earlier_message") : k("busy");
  return presenceStatus(p);
}

export function decideLane(p: Presence, c: DeliveryContext): LaneDecision {
  const pc = classifyPresence(p);
  const dc = classifyDelivery(c);
  const lane = LANE_TABLE[pc][dc];
  const hostUnchecked =
    c.host !== "codex" &&
    typeof c.hostVersion === "string" &&
    versionVerdict(c.rules, "registry", c.hostVersion) === "unchecked"
      ? c.hostVersion
      : undefined;
  const report =
    (p.state === "unknown" && p.why === "unchecked_version" ? p.version : undefined) ??
    hostUnchecked;
  return {
    lane,
    status: cellStatus(lane, p, pc, dc, c.target === "fork" && c.forkFormatNotMeasured === true),
    cell: `${pc}/${dc}`,
    ...(report ? { reportVersion: report } : {}),
  };
}

export const MARKER_FORMAT = /^BBO-[A-Za-z0-9]{16,64}$/;

export class MarkerLedger {
  private readonly byMarker = new Map<string, string>();
  private readonly byDelivery = new Map<string, string>();
  issue(deliveryId: string, nonce: string): string {
    const marker = `BBO-${nonce}`;
    if (!MARKER_FORMAT.test(marker)) throw new Error("malformed marker nonce");
    if (this.byDelivery.has(deliveryId)) throw new Error("delivery already has a marker");
    if (this.byMarker.has(marker)) throw new Error("marker already used");
    this.byMarker.set(marker, deliveryId);
    this.byDelivery.set(deliveryId, marker);
    return marker;
  }
  deliveryOf(marker: string): string | undefined {
    return this.byMarker.get(marker);
  }
  markerOf(deliveryId: string): string | undefined {
    return this.byDelivery.get(deliveryId);
  }
}

export type AckState = "handed" | "held" | "accepted" | "working" | "done" | "failed";

export interface AckOptions {
  sessionKind?: "terminal" | "desktop";
  acceptWithinMs?: number;
  denyTransitionMeasured?: boolean;
  declineAfterMs?: number;
  backgroundLimitMs?: number;
  workingLimitMs?: number;
  expect: AcceptOpts;
}

export interface AckObservation {
  at: number;
  presence: Presence;
  scan: TurnScan | null;
}

export interface AckSnapshot {
  state: AckState;
  status: MaStatus;
  holdConfirmed: boolean;
  withdrawResend: boolean;
  answeredLate?: true;
}

const HELD_EXPIRY_MS = { terminal: 10 * 60_000, desktop: 5 * 60_000 } as const;
const REVIVABLE: ReadonlySet<string> = new Set([
  "held_expired",
  "held_declined",
  "open_twice",
  "session_state_unknown",
  "format_not_measured",
  "host_unchecked",
]);

const sameWriter = (a: AcceptOpts, b: AcceptOpts): boolean =>
  a.lane === "live"
    ? b.lane === "live" && a.writerPid === b.writerPid
    : b.lane === "headless" && a.sessionId === b.sessionId;

export class AckTracker {
  private st: AckState = "handed";
  private s: MaStatus = status("working");
  private heldAt: number | undefined;
  private holdConfirmed = false;
  private sawPrompt = false;
  private deliverEvidence = false;
  private idleSince: number | undefined;
  private withdrawResend = false;
  private acceptedAt: number | undefined;
  private bgSince: number | undefined;
  private late = false;
  private readonly o: Required<Omit<AckOptions, "sessionKind" | "expect">> & {
    sessionKind: "terminal" | "desktop";
  };
  private readonly expect: AcceptOpts;

  constructor(
    private readonly handedAt: number,
    readonly marker: string,
    opts: AckOptions,
  ) {
    if (!marker.trim()) throw new Error("a delivery needs its marker");
    this.expect = opts.expect;
    this.o = {
      sessionKind: opts.sessionKind ?? "terminal",
      acceptWithinMs: opts.acceptWithinMs ?? 15_000,
      denyTransitionMeasured: opts.denyTransitionMeasured ?? true,
      declineAfterMs: opts.declineAfterMs ?? 5_000,
      backgroundLimitMs: opts.backgroundLimitMs ?? 60 * 60_000,
      workingLimitMs: opts.workingLimitMs ?? 2 * 60 * 60_000,
    };
  }

  blocksNextLive(at: number): boolean {
    if (
      this.st === "handed" ||
      this.st === "held" ||
      this.st === "accepted" ||
      this.st === "working"
    )
      return true;
    if (this.st === "failed" && this.s.reason === "held_declined" && this.heldAt !== undefined)
      return at - this.heldAt < HELD_EXPIRY_MS[this.o.sessionKind];
    return false;
  }

  snapshot(): AckSnapshot {
    return {
      state: this.st,
      status: this.s,
      holdConfirmed: this.holdConfirmed,
      withdrawResend: this.withdrawResend,
      ...(this.late ? { answeredLate: true as const } : {}),
    };
  }

  observe(ob: AckObservation): AckSnapshot {
    const { at, presence } = ob;
    const scan =
      ob.scan && ob.scan.marker === this.marker && sameWriter(this.expect, ob.scan.expect)
        ? ob.scan
        : null;
    if (this.st === "done") return this.snapshot();
    if (this.st === "failed" && this.s.reason === "timeout" && this.acceptedAt !== undefined)
      return this.endedAfterLimit(presence, scan);
    if (this.st === "failed") {
      if (!(this.s.reason && REVIVABLE.has(this.s.reason) && scan?.accepted))
        return this.snapshot();
      if (this.s.reason === "held_expired" || this.s.reason === "held_declined")
        this.withdrawResend = true;
      if (this.acceptedAt === undefined) {
        this.set("accepted", "working", "accepted");
        this.acceptedAt = at;
        return this.progress(at, presence, scan, true);
      }
      this.st = "working";
      return this.progress(at, presence, scan, false);
    }

    if (presence.state === "unavailable") {
      this.idleSince = undefined;
      if (this.st !== "held") this.s = status("temporarily_unavailable", "registry_unavailable");
      return this.snapshot();
    }

    if (scan?.accepted) {
      const fresh = this.acceptedAt === undefined;
      if (fresh) {
        this.acceptedAt = at;
        this.set("accepted", "working", "accepted");
      }
      return this.progress(at, presence, scan, fresh);
    }
    if (this.st === "accepted" || this.st === "working")
      return this.progress(at, presence, scan, false);
    return this.beforeAcceptance(at, presence, scan);
  }

  private beforeAcceptance(at: number, presence: Presence, scan: TurnScan | null): AckSnapshot {
    const expiry = HELD_EXPIRY_MS[this.o.sessionKind];
    if (presence.state === "closed") return this.fail("session_closed");
    if (presence.state === "unknown" || presence.state === "open_twice") {
      this.idleSince = undefined;
      const reason: MaStatusReason =
        presence.state === "open_twice"
          ? "open_twice"
          : presence.why === "unchecked_version"
            ? "host_unchecked"
            : presence.why === "nonconforming"
              ? "format_not_measured"
              : "session_state_unknown";
      if (at - this.handedAt >= expiry) return this.fail(reason);
      this.s = status("waiting_for_owner", reason);
      return this.snapshot();
    }
    if (scan && !scan.formatMeasured && scan.heldPreview)
      this.s = status("waiting_for_owner", "format_not_measured");
    if (scan?.heldPreview) {
      this.holdConfirmed = true;
      if (this.st === "handed") this.hold(at);
    } else if (this.st === "handed" && at - this.handedAt >= this.o.acceptWithinMs) {
      this.hold(at);
    }
    if (this.st !== "held") return this.snapshot();
    if (
      presence.state === "open" &&
      (presence.activity === "busy" || presence.activity === "shell")
    )
      this.deliverEvidence = true;
    if (scan?.enqueued || scan?.releasedAfterHold) this.deliverEvidence = true;
    if (
      presence.state === "open" &&
      presence.activity === "waiting" &&
      (presence.waitCause ?? waitCauseOf(presence.waitingFor)) === "permission_prompt"
    )
      this.sawPrompt = true;
    const idleNow = presence.state === "open" && presence.activity === "idle";
    if (
      this.o.denyTransitionMeasured &&
      this.holdConfirmed &&
      this.sawPrompt &&
      !this.deliverEvidence &&
      scan !== null &&
      scan.formatMeasured &&
      idleNow
    ) {
      this.idleSince ??= at;
      if (at - this.idleSince >= this.o.declineAfterMs) return this.fail("held_declined");
    } else {
      this.idleSince = undefined;
    }
    if (at - this.heldAt! >= expiry) return this.fail("held_expired");
    return this.snapshot();
  }

  private hold(at: number): void {
    this.heldAt = at;
    this.set("held", "held", "held_by_host");
  }

  private progress(
    at: number,
    presence: Presence,
    scan: TurnScan | null,
    fresh: boolean,
  ): AckSnapshot {
    if (this.acceptedAt !== undefined && at - this.acceptedAt >= this.o.workingLimitMs)
      return this.fail("timeout");
    if (scan?.interrupted) return this.fail("turn_interrupted");
    const turnOver =
      scan !== null && scan.formatMeasured && scan.turnEnded && scan.openTasks.length === 0;
    if (presence.state === "closed") {
      if (turnOver && !scan.apiError) return this.finish();
      return this.fail("session_closed");
    }
    if (presence.state === "unknown" || presence.state === "open_twice") {
      this.set(
        "working",
        "working",
        presence.state === "open_twice" ? "open_twice" : "session_state_unknown",
      );
      return this.snapshot();
    }
    if (!scan) return this.snapshot();
    if (!scan.formatMeasured) {
      this.set("working", "waiting_for_owner", "format_not_measured");
      return this.snapshot();
    }
    if (scan.turnEnded && scan.apiError) {
      const r = classifyHostFailure({
        host: "claude-code",
        code: scan.apiError.code,
        status: scan.apiError.status,
        text: scan.apiError.text,
        apiError: scan.apiError.apiError,
      });
      if (r === "usage_exhausted") {
        const at = planLimitReport(scan.apiError.text ?? "", scan.apiError.resetsAt).resets_at;
        return this.fail(r, at);
      }
      return this.fail(
        r !== "host_error"
          ? r
          : scan.apiError.status === 404 ||
              /invalid_request|not_found/i.test(scan.apiError.code ?? "")
            ? "host_config"
            : "host_error",
      );
    }
    if (
      presence.state === "open" &&
      typeof presence.entry.startedAt === "number" &&
      (scan.acceptedWrittenAt === undefined || presence.entry.startedAt > scan.acceptedWrittenAt)
    )
      return this.fail("turn_interrupted");
    if (turnDone(scan, presence)) return this.finish();
    const background =
      scan.openTasks.length > 0 || (presence.state === "open" && presence.activity === "shell");
    if (scan.turnEnded && background) {
      this.bgSince ??= at;
      if (at - this.bgSince >= this.o.backgroundLimitMs) return this.fail("timeout");
      this.set("working", "working", "background");
    } else if (presence.state === "open" && presence.activity === "waiting") {
      this.set("working", "waiting_for_owner", presenceStatus(presence).reason);
    } else if (fresh) {
      this.set("accepted", "working", "accepted");
    } else {
      this.set("working", "working", null);
    }
    return this.snapshot();
  }

  private endedAfterLimit(presence: Presence, scan: TurnScan | null): AckSnapshot {
    if (!scan || !scan.formatMeasured || scan.accepted === null || scan.interrupted)
      return this.snapshot();
    if (!scan.turnEnded || scan.apiError || scan.openTasks.length > 0) return this.snapshot();
    if (
      presence.state === "open" &&
      typeof presence.entry.startedAt === "number" &&
      (scan.acceptedWrittenAt === undefined || presence.entry.startedAt > scan.acceptedWrittenAt)
    )
      return this.snapshot();
    if (presence.state !== "closed" && !turnDone(scan, presence)) return this.snapshot();
    this.late = true;
    return this.finish();
  }

  private finish(): AckSnapshot {
    this.st = "done";
    this.s = status("done");
    return this.snapshot();
  }

  private set(st: AckState, kind: MaStatus["kind"], reason: MaStatus["reason"]): void {
    this.st = st;
    this.s = status(kind, reason);
  }

  private fail(reason: MaStatusReason, resetsAt?: string): AckSnapshot {
    this.st = "failed";
    this.s = { ...status("failed", reason), ...(resetsAt ? { resetsAt } : {}) };
    return this.snapshot();
  }
}

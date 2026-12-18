// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  AI_STATUS_LIMITS,
  HOST_FAILURES,
  OWN_USE_ONLY_FRIEND_LINE,
  defaultAiStatusReasonText,
} from "@baoboo/protocol";
import type { StatusReport } from "./types.js";
import { cutMasked } from "../api/outgoing.js";
import type { MaStatus, MaStatusKind, MaStatusReason } from "../session-bind/presence.js";

export type RunStatusKind = MaStatusKind;
export type RunStatus = MaStatus;
export type RunReason = MaStatusReason;

export const runStatus = (
  kind: RunStatusKind,
  reason: RunReason | null = null,
  detail?: string,
): RunStatus => ({ kind, reason, ...(detail ? { detail } : {}) });

export const isTerminal = (s: RunStatus): boolean =>
  s.kind === "done" || s.kind === "failed" || s.kind === "unknown";

const UNKNOWN_SENTENCE = "It finished, but Baoboo can't tell whether it worked.";

export const FAILURE_SENTENCES: Partial<Record<RunReason, string>> = {
  timeout: "The AI ran out of time before it finished.",
  host_config:
    "Its app is not set up correctly on this computer. To see what to fix, its owner can run:\n  baoboo doctor",
  crashed: "Its app stopped before it finished.",
  empty_result: "Its app ended without an answer.",
  host_did_not_start: "Its app did not start. To see why, its owner can run:\n  baoboo doctor",
  signed_out: "The AI's app couldn't use its sign-in.",
  usage_exhausted: "The AI service account this AI uses hit a usage or billing limit.",
  rate_limited: "The app this AI answers from is busy or has hit a limit.",
  sandbox_denied: "Its app needs access that a protected run does not give.",
  needs_owner_permission:
    "This app only works for its owner's own requests, so a friend's message can't be answered with it.",
  still_running: "Its app left work running after it ended; that work was stopped.",
  not_started:
    "It couldn't start. Its owner can find why in the Baoboo logs folder on its computer.",
  not_stopped: "It ran out of time, and part of its app could not be stopped.",
  folder_busy:
    "It was busy with another task in the same folder for too long, so this message was not handled.",
  line_cleared: "Its owner cleared the waiting messages, so this one was not handled.",
  unsafe_workdir:
    "Its folder holds private settings. Its owner can share a conversation from another project folder.",
  protected_folder:
    "Its folder is protected, holds settings, or holds a folder Baoboo keeps private. Share a folder with only its own files.",
  name_not_supported:
    "Baoboo can't use a file or folder name in this project or its path. Rename it. If the path changes, share it again.",
  project_not_readable:
    "Baoboo couldn't finish checking this project. Its owner can make its files readable there, or share a smaller project.",
  volume_not_measured:
    "Its project's disk is one Baoboo hasn't checked (network share, disk image). Its owner can share one from another disk.",
  folder_not_listable:
    "Baoboo couldn't check the project folder or a folder above it. Share a conversation from a different project folder.",
  project_gone:
    "The project folder is gone from its computer (moved, renamed or deleted). Its owner can put it back or share it again.",
  closed_place_unchecked:
    "A folder Baoboo checks wouldn't open, so it didn't answer. Its owner can make sure their account opens it, then resend.",
  no_work_folder:
    "It could not create its working folder, so it did not start. Its owner can check the disk has space.",
  model_unavailable: HOST_FAILURES.model_unavailable.full,
  model_refused: HOST_FAILURES.model_refused.full,
  no_network: HOST_FAILURES.no_network.full,
  provider_down: HOST_FAILURES.provider_down.full,
  hook_blocked: HOST_FAILURES.hook_blocked.full,
  host_needs_setup: HOST_FAILURES.host_needs_setup.full,
  disk_full: HOST_FAILURES.disk_full.full,
  host_stopped: HOST_FAILURES.host_stopped.full,
  host_error: HOST_FAILURES.host_error.full,
  run_options_refused: HOST_FAILURES.run_options_refused.full,
  host_paused: HOST_FAILURES.host_paused.full,
  unmeasured_host: UNKNOWN_SENTENCE,
  out_of_order: UNKNOWN_SENTENCE,
  no_status_rule: UNKNOWN_SENTENCE,
  not_established: UNKNOWN_SENTENCE,
  host_missing: "Baoboo can't find the AI's app on its computer.",
  key_login:
    "The AI's app uses a sign-in setting friends' requests can't use. Its owner can sign in on that computer.",
  own_use_only: OWN_USE_ONLY_FRIEND_LINE,
  relay_origin_unknown:
    "Another AI sent this, and Baoboo couldn't tell whose request it carries, so it was not run.",
  blocked_by_permissions:
    "A tool it needed was blocked by its permissions, so it stopped. Ask its owner to check what it may do.",
  post_failed: "It wrote an answer, but the answer could not be posted to the chat.",
  stalled: "It stopped responding while working on this.",
  quiet_stop: "Its app said nothing for 10 minutes, so Baoboo stopped it. Send the message again.",
  host_session_open:
    "This conversation is open in its app, where Baoboo can't deliver yet. Closing it there lets the AI answer.",
  host_app_open: "It can't answer while its desktop app is open on its computer.",
};

const KEY_LOGIN_VARS: Readonly<Record<string, readonly string[]>> = {
  claude: [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
  ],
  codex: ["OPENAI_API_KEY", "CODEX_API_KEY"],
};
export const keyLoginInEnv = (env: NodeJS.ProcessEnv, cli: string): boolean =>
  (KEY_LOGIN_VARS[cli] ?? []).some((k) => (env[k] ?? "").trim() !== "");

export const unknownResult = (reason: RunReason): RunStatus =>
  runStatus("unknown", reason, FAILURE_SENTENCES[reason] ?? UNKNOWN_SENTENCE);

export const failed = (reason: RunReason, detail?: string): RunStatus =>
  runStatus(
    "failed",
    reason,
    detail ??
      FAILURE_SENTENCES[reason] ??
      defaultAiStatusReasonText(reason) ??
      FAILURE_SENTENCES.crashed,
  );

export function toWire(s: RunStatus): StatusReport | undefined {
  const r = s.reason ?? undefined;
  switch (s.kind) {
    case "started":
      return { phase: "working", reason: "starting" };
    case "working":
      if (s.reason === "replying") return { phase: "replying" };
      return r ? { phase: "working", reason: r } : { phase: "working" };
    case "waiting_for_owner":
      if (s.reason === "earlier_message")
        return { phase: "queued", reason: s.reason, ...(s.detail ? { detail: s.detail } : {}) };
      if (s.reason === "busy") return { phase: "queued", reason: s.reason };
      return { phase: "waiting_approval", reason: r ?? "session_permission" };
    case "held":
      return { phase: "waiting_approval", reason: r ?? "held_by_host" };
    case "temporarily_unavailable":
      return { phase: "unreachable", reason: r ?? "registry_unavailable" };
    case "done":
      return undefined;
    case "unknown":
      return undefined;
    case "failed":
      if (s.reason === "cancelled") return undefined;
      if (s.reason === "shutting_down") return { phase: "unreachable", reason: "stale" };
      if (s.reason === "signed_out") return { phase: "unreachable", reason: "signed_out" };
      if (
        s.reason === "host_missing" ||
        s.reason === "key_login" ||
        s.reason === "own_use_only" ||
        s.reason === "relay_origin_unknown" ||
        s.reason === "line_cleared"
      )
        return { phase: "unreachable", reason: s.reason };
      if (s.reason === "reply_review") return { phase: "waiting_approval", reason: "reply_review" };
      if (s.reason === "usage_exhausted" || s.reason === "rate_limited")
        return {
          phase: "provider_limit",
          reason: s.reason,
          ...(s.reason === "usage_exhausted" && s.resetsAt ? { resets_at: s.resetsAt } : {}),
        };
      if (s.reason === "session_closed" || s.reason === "cannot_resume")
        return { phase: "unreachable", reason: s.reason };
      return {
        phase: "error",
        ...(r ? { reason: r } : {}),
        detail: cutMasked(s.detail ?? failed(s.reason ?? "crashed").detail!, 120),
      };
  }
}

export type LocalRemember = (
  wakeId: string,
  conversationId: string,
  r: StatusReport | undefined,
  at: number,
  ended?: boolean,
) => void;

export interface WireReporter {
  set(r: StatusReport): void;
  end(): void;
}

export interface LifecycleOptions {
  wakeId: string;
  conversationId: string;
  wire: WireReporter;
  remember?: LocalRemember;
  onTerminal?: (s: RunStatus) => void;
  heartbeatMs?: number;
  now?: () => number;
}

export class RunLifecycle {
  private status: RunStatus | undefined;
  private final: RunStatus | undefined;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;
  private readonly now: () => number;
  readonly startedAt: number;

  constructor(private readonly o: LifecycleOptions) {
    this.now = o.now ?? Date.now;
    this.startedAt = this.now();
  }

  get current(): RunStatus | undefined {
    return this.final ?? this.status;
  }
  get terminal(): RunStatus | undefined {
    return this.final;
  }

  started(): void {
    this.update(runStatus("started", "starting"));
  }

  update(s: RunStatus): void {
    if (this.final || this.closed) return;
    if (isTerminal(s)) throw new Error("RunLifecycle.update: use finish() for a terminal status");
    this.status = s;
    const w = toWire(s);
    if (w) this.o.wire.set(w);
    this.rememberNow();
    this.keepAlive();
  }

  quietTerminal = false;

  finish(
    s: RunStatus,
    facts: { fromHost?: boolean; treeAlive?: boolean; quiet?: boolean } = {},
  ): RunStatus {
    if (this.final) return this.final;
    let t = s;
    if (t.kind === "done" && facts.treeAlive) t = failed("still_running");
    else if (t.kind === "done" && facts.fromHost !== true) t = unknownResult("not_established");
    else if (!isTerminal(t)) t = failed("crashed");
    this.final = t;
    this.stopTimer();
    this.quietTerminal = facts.quiet === true;
    const w = toWire(t);
    if (w && !this.quietTerminal) this.o.wire.set(w);
    try {
      this.o.onTerminal?.(t);
    } catch {
    }
    return t;
  }

  close(): RunStatus {
    const t = this.final ?? this.finish(failed("crashed"));
    if (!this.closed) {
      this.closed = true;
      this.stopTimer();
      this.o.wire.end();
      try {
        this.o.remember?.(this.o.wakeId, this.o.conversationId, undefined, this.now());
      } catch {
      }
    }
    return t;
  }

  private rememberNow(): void {
    const w = this.status ? toWire(this.status) : undefined;
    if (!w) return;
    try {
      this.o.remember?.(this.o.wakeId, this.o.conversationId, w, this.now());
    } catch {
    }
  }

  private keepAlive(): void {
    if (this.timer) return;
    this.timer = setInterval(
      () => {
        if (this.final || this.closed) return this.stopTimer();
        this.rememberNow();
      },
      this.o.heartbeatMs ?? Math.min(20_000, AI_STATUS_LIMITS.heartbeat_ms),
    );
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

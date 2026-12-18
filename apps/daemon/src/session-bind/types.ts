// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { BindingMode } from "@baoboo/protocol";
import type { FormatHold } from "./format-gate.js";

export type BindingHost = string;

export type EnvelopeRole = "owner_account" | "owner_instruction" | "friend" | "friend_agent";

export type RoleLabel = EnvelopeRole | "group_member";
export function roleLabel(
  role: EnvelopeRole,
  senderRelation: string | null | undefined,
): RoleLabel {
  return role === "friend" && senderRelation === "group_member" ? "group_member" : role;
}

export const DELIVERY_OUTCOMES = [
  "live",
  "resume",
  "queued_busy",
  "waiting_owner",
  "held",
  "stale",
  "unsupported",
  "no_reply",
  "disconnected",
  "dropped",
  "paused",
  "owner_review",
  "fork",
] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

import type { DELIVERIES } from "@baoboo/protocol";
export function toWireDelivery(d: DeliveryOutcome): (typeof DELIVERIES)[number] {
  switch (d) {
    case "waiting_owner":
      return "queued_busy";
    case "paused":
      return "held";
    case "disconnected":
    case "dropped":
    case "owner_review":
      return "no_reply";
    default:
      return d;
  }
}

export type SessionState = "open" | "closed" | "unknown";

export interface BoundSession {
  host: BindingHost;
  nativeSessionId: string;
  workdir: string;
  transport: "inbox_socket" | "codex_exec";
  boundAt: string;
  permissionSnapshot: string | null;
  mode: BindingMode;
  entrypoint?: string;
  pid?: number;
  procStart?: string;
  version?: string;
  label?: string;
  hostDir?: string;
}

export interface HostCapabilities {
  live: boolean;
  resume: boolean;
  reasons: { live?: string; resume?: string };
}

export interface SessionProbe {
  state: SessionState;
  stale?: "missing" | "superseded" | "pid_mismatch";
  idle?: boolean;
  waitingFor?: string;
  pid?: number;
  version?: string;
  entrypoint?: string;
  reason?: string;
  twice?: boolean;
  formatHold?: FormatHold;
}

export interface TurnSnapshot {
  formatHold?: FormatHold;
  seen: boolean;
  complete: boolean;
  text: string | null;
  permissionMode?: string;
  modeUnread?: true;
  mixed?: boolean;
  ownerInput?: boolean;
  hostInput?: boolean;
  acted?: boolean;
  background?: boolean;
  ownerResumed?: boolean;
  deferred?: Array<{ id: string; name: string; prompt?: string }>;
  tools?: string[];
  replying?: boolean;
  apiError?: { code?: string; text?: string; apiError?: string; resetsAt?: number };
  approvalAsked?: boolean;
  pendingTool?: { name: string; at?: number };
}

export interface TurnWait {
  nonceTimeoutMs?: number;
  turnTimeoutMs?: number;
  signal?: AbortSignal;
  fromOffset?: number;
}

export type TurnResult =
  | { status: "reply"; text: string; permissionMode?: string }
  | { status: "no_reply"; permissionMode?: string }
  | { status: "not_seen" }
  | { status: "timeout" }
  | { status: "aborted" };

export interface ResumeRequest {
  wakeId: string;
  preamble: string;
}

export interface ResumeResult {
  outcome: "replied" | "no_reply" | "error" | "unsupported";
  error?: string;
  formatHold?: FormatHold;
  handOffRefused?: "failed" | "canceled" | "ended" | "gone" | "not_ours";
}

export interface SessionHost {
  readonly id: BindingHost;
  capabilities(entrypoint?: string): HostCapabilities;
  detect(nativeId: string): Promise<SessionState>;
  probe(o?: { reading?: boolean }): Promise<SessionProbe>;
  isIdle(): Promise<boolean>;
  tailOffset(): number;
  inject(text: string): Promise<void>;
  transcriptFile?(): string | undefined;
  peekTurn(nonce: string, fromOffset?: number): TurnSnapshot;
  awaitTurn(nonce: string, w?: TurnWait): Promise<TurnResult>;
  readPermissionMode(): string | undefined;
  permissionModeUnread?(): boolean;
  effectiveInbound(): "accept" | "hold" | "refuse" | undefined;
  versionVerified(version: string | undefined): boolean;
  resumeClosed(req: ResumeRequest): Promise<ResumeResult>;
}

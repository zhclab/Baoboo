// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import type { AgentConfig } from "../core/config.js";
import type { Cleanliness } from "./lineage.js";
import { ancestorsOf } from "./peer.js";
import type { TeamRefusal } from "./text.js";
import { registerOwnSecret } from "../core/own-secrets.js";
const ownSecret = (s: string): string => (registerOwnSecret(s), s);

export type HostSession =
  | { kind: "ai"; agent: AgentConfig; sessionId: string; hostStartMs: number; cwd?: string }
  | { kind: "none" }
  | { kind: "temporary" };

export interface Registration {
  secret: string;
  pid: number;
  startMs: number;
  hostPid: number;
}

export interface SenderCheckDeps {
  peerPid(): number | undefined | Promise<number | undefined>;
  startOf(pid: number): number | undefined;
  parentOf(pid: number): number | undefined;
  ownPids(): number[];
  isOurToolProcess(pid: number): boolean | "cannot_tell";
  resolveHost(hostPid: number): Promise<HostSession>;
  sessionClean(q: { sessionId: string; cwd?: string }): Cleanliness;
  codriveOn(agent: AgentConfig): boolean | "cannot_tell";
}

export type SenderCheck =
  | {
      ok: true;
      agent: AgentConfig;
      sessionId: string;
      peerPid: number;
      hostPid: number;
      hostStartMs: number;
      cwd?: string;
    }
  | { ok: false; reason: TeamRefusal };

const sameSecret = (a: string, b: unknown): boolean =>
  typeof b === "string" &&
  a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function checkRegistration(
  d: Pick<SenderCheckDeps, "peerPid" | "startOf" | "parentOf" | "ownPids" | "isOurToolProcess">,
): Promise<{ ok: true; reg: Registration } | { ok: false; reason: TeamRefusal }> {
  const peer = await d.peerPid();
  if (peer === undefined) return { ok: false, reason: "cannot_tell_session" };
  const start = d.startOf(peer);
  const host = d.parentOf(peer);
  if (start === undefined || host === undefined || host <= 1)
    return { ok: false, reason: "cannot_tell_session" };
  const up = ancestorsOf(peer, (p) => d.parentOf(p));
  if (!up) return { ok: false, reason: "cannot_tell_session" };
  const own = new Set(d.ownPids());
  if (own.has(peer) || up.some((p) => own.has(p)))
    return { ok: false, reason: "started_by_baoboo" };
  const ours = d.isOurToolProcess(peer);
  if (ours === "cannot_tell") return { ok: false, reason: "cannot_tell_session" };
  if (!ours) return { ok: false, reason: "not_baoboo_tool" };
  return {
    ok: true,
    reg: {
      secret: ownSecret(crypto.randomBytes(32).toString("base64url")),
      pid: peer,
      startMs: start,
      hostPid: host,
    },
  };
}

async function samePeer(d: SenderCheckDeps, reg: Registration): Promise<boolean> {
  const peer = await d.peerPid();
  return peer === reg.pid && d.startOf(peer) === reg.startMs && d.parentOf(peer) === reg.hostPid;
}

export async function checkLocalSender(
  d: SenderCheckDeps,
  reg: Registration | undefined,
  secret: unknown,
): Promise<SenderCheck> {
  if (!reg || !sameSecret(reg.secret, secret)) return { ok: false, reason: "not_baoboo_tool" };
  if (!(await samePeer(d, reg))) return { ok: false, reason: "cannot_tell_session" };
  const s = await d.resolveHost(reg.hostPid);
  if (s.kind === "temporary") return { ok: false, reason: "cannot_tell_session" };
  if (s.kind !== "ai") return { ok: false, reason: "not_your_session" };
  const clean = d.sessionClean({ sessionId: s.sessionId, ...(s.cwd ? { cwd: s.cwd } : {}) });
  if (!clean.clean)
    return { ok: false, reason: clean.why === "codrive" ? "codrive_on" : "session_not_clean" };
  const cd = d.codriveOn(s.agent);
  if (cd === "cannot_tell") return { ok: false, reason: "cannot_tell_session" };
  if (cd) return { ok: false, reason: "codrive_on" };
  if (!(await samePeer(d, reg))) return { ok: false, reason: "cannot_tell_session" };
  return {
    ok: true,
    agent: s.agent,
    sessionId: s.sessionId,
    peerPid: reg.pid,
    hostPid: reg.hostPid,
    hostStartMs: s.hostStartMs,
    ...(s.cwd ? { cwd: s.cwd } : {}),
  };
}

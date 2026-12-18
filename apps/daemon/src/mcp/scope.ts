// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { NoticeScopeSchema } from "@baoboo/protocol";
import { callSession } from "../core/identity.js";
import type { AgentRuntime } from "./runtime.js";

export const NOTICE_SCOPE_ENV = "BAOBOO_NOTICE_SCOPE";
const KV_PREFIX = "notice_scope:";

export type ScopeSource = "run" | "session" | "process";
export interface NoticeScope {
  token: string;
  source: ScopeSource;
}

export function newScopeToken(): string {
  return crypto.randomBytes(16).toString("base64url");
}

const valid = (s: string): boolean => NoticeScopeSchema.safeParse(s).success;

const processScopes = new WeakMap<AgentRuntime, string>();

export function runNoticeScope(claim: unknown): { noticeScope: string | null } {
  const s = (claim as { notice_scope?: unknown } | null | undefined)?.notice_scope;
  return { noticeScope: typeof s === "string" && valid(s) ? s : null };
}

export function noticeScope(rt: AgentRuntime, o: { create: boolean }): NoticeScope | undefined {
  if (rt.noticeScope !== undefined)
    return rt.noticeScope !== null && valid(rt.noticeScope)
      ? { token: rt.noticeScope, source: "run" }
      : undefined;
  const call = callSession.getStore();
  const env = call?.env ?? process.env;
  const fromEnv = env[NOTICE_SCOPE_ENV];
  if (fromEnv !== undefined && fromEnv !== "")
    return valid(fromEnv) ? { token: fromEnv, source: "run" } : undefined;
  const s = call?.session;
  if (s) {
    const key = `${KV_PREFIX}${s.host}:${s.sessionId}`;
    let token: string | undefined;
    try {
      token = rt.store.getKv(key);
    } catch {
      return undefined;
    }
    if (token !== undefined && valid(token)) return { token, source: "session" };
    if (!o.create) return undefined;
    token = newScopeToken();
    try {
      rt.store.setKv(key, token);
    } catch {
      return undefined;
    }
    return { token, source: "session" };
  }
  let token = processScopes.get(rt);
  if (!token) {
    if (!o.create) return undefined;
    token = newScopeToken();
    processScopes.set(rt, token);
  }
  return { token, source: "process" };
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  MessageSchema,
  PermissionRequestSchema,
  type PermissionRequest,
  type Message,
  type PermissionReason,
  type WakePolicy,
} from "@baoboo/protocol";
import path from "node:path";
import { expandHome } from "../core/paths.js";
import { isInside } from "./files.js";
import { plainlyInside, type RootSpec } from "../core/path-identity.js";
import type { ApiClient } from "../api/client.js";
import type { Store } from "../core/store.js";
import type { WakeTracker } from "../core/wakes.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { errorMessage, sleep } from "../core/util.js";
import { scanSecrets } from "../session-bind/secrets.js";
import { maskSecrets } from "../tasks/secret-mask.js";
import { withShellPathsAside, type ShellPathOptions } from "./shell-paths.js";
import { isPinnedOwnersOwn, pinnedOwnerOf, scheduleOwnerTrigger } from "../core/peer-admission.js";
import { pinnedOwnerPolicy } from "../adapters/policy.js";
import { namedRun } from "../api/run-read.js";

export interface ClaudePermissionRequest {
  request_id: string;
  tool_name: string;
  description: string;
  input_preview: string;
}

export type Verdict = "allow" | "deny";

export interface PermissionBridgeOptions {
  api: ApiClient;
  store: Store;
  tracker: WakeTracker;
  sendVerdict(requestId: string, behavior: Verdict): Promise<void>;
  pollMs?: number;
  timeoutMs?: number;
  log?: Logger;
  cwd?: () => string | undefined;
}

export const WRITE_OR_EXEC = /^(Bash|Write|Edit|MultiEdit|NotebookEdit|BashOutput|KillShell)$/;

export type LocalDecision =
  | { action: "allow" }
  | { action: "deny"; message: string }
  | { action: "ask"; reason: PermissionReason };

export function pathsInInput(input: Record<string, unknown> | undefined): string[] {
  const out: string[] = [];
  for (const k of ["file_path", "path", "notebook_path"]) {
    const v = input?.[k];
    if (typeof v === "string" && v.length > 0) out.push(v);
  }
  return out;
}

export function decidePermission(
  policy: WakePolicy,
  toolName: string,
  input?: Record<string, unknown>,
  home?: string,
  allowedRoots?: readonly RootSpec[],
  cwd?: string,
): LocalDecision {
  const { exec_policy, sandbox, sender_relation } = policy;
  const abs = (p: string): string | undefined => {
    const e = expandHome(p, home);
    if (path.isAbsolute(e)) return path.resolve(e);
    return cwd && path.isAbsolute(cwd) ? path.resolve(cwd, e) : undefined;
  };
  const ownerDriven = sender_relation === "owner" || sender_relation === "owner_agent";
  if (exec_policy === "readonly" && WRITE_OR_EXEC.test(toolName)) {
    return {
      action: "deny",
      message:
        "This conversation is read-only for you: you can read files, but not change files or run commands. Skip this step and tell the requester what you could do and what was blocked.",
    };
  }
  if (exec_policy === "allow" && ownerDriven && sandbox.confine_to_workdir === false) {
    return { action: "allow" };
  }
  const denied = sandbox.deny_paths.map((d) => path.resolve(expandHome(d, home)));
  const touchesSensitive = pathsInInput(input).some((p) => {
    const a = abs(p);
    return a !== undefined && denied.some((d) => isInside(a, d));
  });
  if (touchesSensitive) return { action: "ask", reason: "sensitive_path" };
  const named = pathsInInput(input);
  if (
    exec_policy === "allow" &&
    allowedRoots &&
    named.length > 0 &&
    named.every((p) => {
      const a = abs(p);
      return a !== undefined && plainlyInside(a, allowedRoots);
    })
  ) {
    return { action: "allow" };
  }
  return {
    action: "ask",
    reason: exec_policy === "confirm" ? "exec_confirm_policy" : "outside_workdir",
  };
}

export interface OwnerAskContext {
  api: ApiClient;
  store: Store;
  pollMs?: number;
  timeoutMs?: number;
  cancelled?: () => boolean;
  ended?: AbortSignal;
  stillWanted?: () => boolean;
  withdrawRetryMs?: readonly number[];
}

export const CARD_PREVIEW_MAX = 4000;
const CARD_DESCRIPTION_MAX = 240;
const MASK_WINDOW = 64 * 1024;
const PATH_MARK = (i: number) => `\u0000${i}\u0000`;

const PATH_KEYS = "(?:file_path|notebook_path|path)";
const FORGIVEN_IN_PATHS: ReadonlySet<string> = new Set(["keyword_near_high_entropy"]);
const shownWhole = (p: string): boolean =>
  p.length > 0 && scanSecrets(p).kinds.every((k) => FORGIVEN_IN_PATHS.has(k));
const reEscape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pathForms = (paths: readonly string[]): string[] =>
  [...new Set(paths.filter(shownWhole).flatMap((p) => [p, JSON.stringify(p).slice(1, -1)]))].sort(
    (a, b) => b.length - a.length,
  );
function withPathsAside<T>(text: string, paths: readonly string[], f: (t: string) => T): T {
  let t = text;
  pathForms(paths).forEach((x, i) => {
    const at = new RegExp(
      `(?<=(?:"${PATH_KEYS}":"|^[^\\s:]+: |, ))${reEscape(x)}(?=",|"\\}|, |$)`,
      "g",
    );
    t = t.replace(at, PATH_MARK(i));
  });
  return f(t);
}
const putPathsBack = (text: string, paths: readonly string[]): string => {
  let t = text;
  pathForms(paths).forEach((x, i) => (t = t.split(PATH_MARK(i)).join(x)));
  return t;
};

export function cardHoldsSecret(
  text: string,
  paths: readonly string[],
  o: ShellPathOptions = {},
): boolean {
  const scan = (t: string): boolean => withPathsAside(t, paths, (x) => scanSecrets(x).hit);
  if (withShellPathsAside(text, scan, (hit) => hit, o)) return true;
  return decodedStrings(text).some(
    (s) => !paths.includes(s) && withShellPathsAside(s, scan, (hit) => hit, { ...o, plain: true }),
  );
}

function decodedStrings(text: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  try {
    walk(JSON.parse(text));
  } catch {
  }
  return out;
}

function maskKeepingPaths(t: string, paths: readonly string[], plain: boolean): string {
  return withShellPathsAside(
    t,
    (x) =>
      putPathsBack(
        withPathsAside(x, paths, (y) => maskSecrets(y).text),
        paths,
      ),
    (r, back) => back(r),
    { plain },
  );
}

export function maskCardText(
  text: string,
  paths: readonly string[],
  o: { max?: number; cutBefore?: boolean; plain?: boolean } = {},
): string {
  let t = text.length > MASK_WINDOW ? text.slice(0, MASK_WINDOW) : text;
  if (o.cutBefore) t = dropHostCuts(t);
  const back = maskKeepingPaths(t, paths, o.plain === true);
  return o.max !== undefined && back.length > o.max ? dropCutTail(back.slice(0, o.max)) : back;
}

const TOKEN_RUN = "[A-Za-z0-9_\\-+/=.:]{6,}";
const BEFORE_ELIDED = new RegExp(`${TOKEN_RUN}(?=\\n\u22EF [^\\n]*elided[^\\n]*\u22EF\\n)`, "g");
const AFTER_ELIDED = new RegExp(`(\u22EF[^\\n]*elided[^\\n]*\u22EF\\n)${TOKEN_RUN}`, "g");
const BEFORE_ELLIPSIS = new RegExp(`${TOKEN_RUN}\u2026`, "g");
function dropHostCuts(t: string): string {
  return t
    .replace(BEFORE_ELIDED, "\u2026")
    .replace(AFTER_ELIDED, "$1\u2026")
    .replace(BEFORE_ELLIPSIS, "\u2026");
}

function dropCutTail(t: string): string {
  const m = /[A-Za-z0-9_\-+/=.:]{6,}$/.exec(t);
  return m ? `${t.slice(0, m.index)}…` : t;
}

function cardText(
  q: {
    description: string;
    inputPreview: string;
    paths?: string[] | undefined;
  },
  o: { signed?: boolean; cutBefore?: boolean } = {},
): { description: string; input_preview: string; paths?: string[] } {
  const paths = q.paths ?? [];
  if (o.signed && cardHoldsSecret(q.inputPreview, paths))
    throw new Error("a signed permission card is never sent with a possible secret in its input");
  return {
    description: maskCardText(q.description, paths, { max: CARD_DESCRIPTION_MAX, plain: true }),
    input_preview: o.signed
      ? q.inputPreview
      : maskCardText(q.inputPreview, paths, {
          max: CARD_PREVIEW_MAX,
          ...(o.cutBefore ? { cutBefore: true } : {}),
        }),
    ...(paths.length > 0
      ? { paths: paths.map((p) => (shownWhole(p) ? p : maskSecrets(p).text)) }
      : {}),
  };
}

export const maskPath = (p: string): string => (shownWhole(p) ? p : maskSecrets(p).text);

export function maskCardFields(body: Record<string, unknown>): Record<string, unknown> {
  const paths = Array.isArray(body.paths)
    ? body.paths.filter((p): p is string => typeof p === "string")
    : [];
  const masked = (t: string, plain = false): string => maskKeepingPaths(t, paths, plain);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "paths" && Array.isArray(v))
      out[k] = v.map((p) => (typeof p === "string" ? maskPath(p) : p));
    else if ((k === "description" || k === "input_preview") && typeof v === "string")
      out[k] = masked(v, k === "description");
  }
  return out;
}

const WITHDRAW_RETRY_MS = [5_000, 20_000, 60_000];

async function withdraw(c: OwnerAskContext, id: string): Promise<PermissionRequest | null> {
  const once = async (): Promise<PermissionRequest | null> => {
    try {
      const res = await c.api.request("POST", `/v1/permissions/${id}/withdraw`, {
        body: { v: 1 },
        maxRetries: 0,
      });
      const r = PermissionRequestSchema.safeParse((res.data as { request?: unknown }).request);
      return r.success ? r.data : null;
    } catch {
      return null;
    }
  };
  const got = await once();
  if (got) return got;
  let n = 0;
  const again = (): void => {
    const wait = (c.withdrawRetryMs ?? WITHDRAW_RETRY_MS)[n++];
    if (wait === undefined) return;
    setTimeout(() => {
      void once().then((r) => {
        if (!r) again();
      });
    }, wait).unref();
  };
  again();
  return null;
}

function sleepUnlessEnded(ms: number, ended: AbortSignal | undefined): Promise<void> {
  if (!ended) return sleep(ms);
  if (ended.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done(): void {
      clearTimeout(t);
      ended?.removeEventListener("abort", done);
      resolve();
    }
    ended.addEventListener("abort", done, { once: true });
  });
}

async function waitForAnswer(
  c: OwnerAskContext,
  first: PermissionRequest,
): Promise<PermissionRequest> {
  const deadline = Date.now() + (c.timeoutMs ?? 60 * 60_000);
  let state = first;
  try {
    while (state.state === "pending") {
      if (c.cancelled?.()) {
        await withdraw(c, first.id);
        return state;
      }
      if (Date.now() >= deadline || c.ended?.aborted || c.stillWanted?.() === false)
        return (await withdraw(c, first.id)) ?? state;
      await sleepUnlessEnded(c.pollMs ?? 2000, c.ended);
      if (c.ended?.aborted || c.cancelled?.()) continue;
      const res = await c.api.request("GET", `/v1/permissions/${first.id}`);
      const next = PermissionRequestSchema.safeParse((res.data as { request?: unknown }).request);
      if (next.success) state = next.data;
    }
  } catch (e) {
    await withdraw(c, first.id);
    throw e;
  }
  return state;
}

export async function askOwner(
  c: OwnerAskContext,
  q: {
    requestKey: string;
    wakeId: string;
    conversationId: string;
    toolName: string;
    description: string;
    inputPreview: string;
    paths?: string[];
    reason: PermissionReason;
    previewCutByHost?: boolean;
    cwd?: string;
  },
): Promise<Verdict> {
  const created = await c.api.request("POST", "/v1/permissions", {
    body: {
      v: 1,
      wake_id: q.wakeId,
      conversation_id: q.conversationId,
      tool_name: q.toolName,
      ...cardText(q, q.previewCutByHost ? { cutBefore: true } : {}),
      reason: q.reason,
      ...(q.cwd ? { cwd: maskPath(q.cwd) } : {}),
    },
    idempotent: true,
  });
  const pr = PermissionRequestSchema.safeParse((created.data as { request?: unknown }).request);
  if (!pr.success) throw new Error("server returned a malformed permission request");
  c.store.mapPermission(q.requestKey, pr.data.id);

  const state = await waitForAnswer(c, pr.data);
  return state.state === "allowed" || state.decision === "allow" ? "allow" : "deny";
}

export async function askOwnerSigned(
  c: OwnerAskContext,
  q: Parameters<typeof askOwner>[1],
): Promise<{ decision: Verdict; requestId: string; signature: unknown }> {
  const created = await c.api.request("POST", "/v1/permissions", {
    body: {
      v: 1,
      wake_id: q.wakeId,
      conversation_id: q.conversationId,
      tool_name: q.toolName,
      ...cardText(q, { signed: true }),
      reason: q.reason,
      needs_signature: true,
      ...(q.cwd ? { cwd: maskPath(q.cwd) } : {}),
    },
    idempotent: true,
  });
  const pr = PermissionRequestSchema.safeParse((created.data as { request?: unknown }).request);
  if (!pr.success) throw new Error("server returned a malformed permission request");
  c.store.mapPermission(q.requestKey, pr.data.id);
  const state = await waitForAnswer(c, pr.data);
  const allow = state.state === "allowed" || state.decision === "allow";
  return {
    decision: allow ? "allow" : "deny",
    requestId: pr.data.id,
    signature: (state as { owner_signature?: unknown }).owner_signature,
  };
}

export function wakeStillTracked(
  tracker: { get(wakeId: string): unknown },
  wakeId: string,
): boolean {
  return tracker.get(wakeId) !== undefined;
}

export class PermissionBridge {
  private readonly log: Logger;
  private readonly pending = new Set<string>();

  constructor(private readonly o: PermissionBridgeOptions) {
    this.log = o.log ?? nullLogger;
  }

  private async triggerOf(id: string | undefined, wakeId: string): Promise<Message | undefined> {
    if (!id) return undefined;
    const local = this.o.store.getMessage(id);
    if (local) return local;
    try {
      const res = await this.o.api.request("GET", `/v1/messages/${id}`, namedRun(wakeId));
      const m = MessageSchema.safeParse((res.data as { message?: unknown }).message);
      if (m.success) {
        this.o.store.upsertMessage(m.data);
        return m.data;
      }
    } catch (e) {
      this.log.warn("could not load the message this run answers", { error: errorMessage(e) });
    }
    return undefined;
  }

  async handle(req: ClaudePermissionRequest): Promise<void> {
    if (this.pending.has(req.request_id)) return;
    const wake = this.o.tracker.current();
    if (!wake) {
      this.log.info("permission request without an active wake; leaving it to the local prompt", {
        tool: req.tool_name,
      });
      return;
    }
    const trig = await this.triggerOf(wake.wake.message_id ?? undefined, wake.wake.id);
    const ownersOwn = isPinnedOwnersOwn(
      pinnedOwnerOf(this.o.store),
      trig ?? scheduleOwnerTrigger(wake.wake as Parameters<typeof scheduleOwnerTrigger>[0]),
    );
    const d = decidePermission(pinnedOwnerPolicy(wake.claim.policy, ownersOwn), req.tool_name);
    if (d.action !== "ask" || !ownersOwn) {
      await this.o.sendVerdict(req.request_id, d.action === "allow" ? "allow" : "deny");
      return;
    }
    const cwd = (this.o.cwd ?? (() => process.cwd()))();
    if (!cwd || !path.isAbsolute(cwd)) {
      this.log.warn("permission request in an unknown folder; denying without a card", {
        tool: req.tool_name,
      });
      await this.o.sendVerdict(req.request_id, "deny");
      return;
    }
    this.pending.add(req.request_id);
    try {
      const verdict = await askOwner(
        {
          api: this.o.api,
          store: this.o.store,
          pollMs: this.o.pollMs,
          timeoutMs: this.o.timeoutMs,
          cancelled: () => !wakeStillTracked(this.o.tracker, wake.wake.id),
          stillWanted: () => wakeStillTracked(this.o.tracker, wake.wake.id),
        },
        {
          requestKey: req.request_id,
          wakeId: wake.wake.id,
          conversationId: wake.wake.conversation_id,
          toolName: req.tool_name,
          description: req.description,
          inputPreview: req.input_preview,
          previewCutByHost: true,
          reason: d.reason,
          cwd,
        },
      );
      await this.o.sendVerdict(req.request_id, verdict);
    } catch (e) {
      this.log.error("permission forwarding failed; denying", { error: errorMessage(e) });
      await this.o.sendVerdict(req.request_id, "deny").catch(() => undefined);
    } finally {
      this.pending.delete(req.request_id);
    }
  }
}

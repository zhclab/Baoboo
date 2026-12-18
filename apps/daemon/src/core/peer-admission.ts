// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostVersionOf } from "./host-version.js";
import {
  HOST_LEVELS,
  HostRulesStore,
  levelVerdict,
  type HostId,
} from "../session-bind/host-rules.js";
import { actionAllowed, type GateInput } from "../session-bind/grants-gate.js";
import type { GrantStore } from "../session-bind/grants-store.js";
import type { Store } from "./store.js";
import { execFile } from "./host-spawn.js";
import { testOnlyEnv } from "./buildflags.js";
import { resolveExecutable } from "./host-paths.js";
import { resolveClaudeProgram } from "../commands/claude-bin.js";
import { programIdentity } from "./program-identity.js";
import { pinnedOwnerOf as rosterPinnedOwnerOf } from "../session-bind/roster.js";

export const judgedAs = (type: string | undefined): "agent" | "human" =>
  type === "human" ? "human" : "agent";

export type PeerRefusal =
  | "not_measured_here"
  | "no_allowed_list"
  | "not_on_allowed_list"
  | "origin_not_allowed"
  | "no_grant";

export type PeerVerdict = { ok: true; owner: boolean } | { ok: false; why: PeerRefusal };

export interface AllowedList {
  allows(actorId: string): boolean | undefined;
  state?(): "ok" | "missing" | "damaged" | "rolled_back";
}

export function listAdmitsRun(i: {
  pinnedOwner: string | undefined;
  allowed: AllowedList | undefined;
  sender: { id: string; type: string };
  originHumanId: string | undefined;
}):
  | { ok: true }
  | { ok: false; why: "not_on_allowed_list" | "origin_not_allowed" | "no_allowed_list" } {
  const owner = i.pinnedOwner?.toLowerCase();
  const isOwner = (id: string | undefined) => !!owner && !!id && id.toLowerCase() === owner;
  if (judgedAs(i.sender.type) === "human" && isOwner(i.sender.id)) return { ok: true };
  const state = i.allowed?.state?.();
  if (!i.allowed || state === undefined || state === "missing") return { ok: true };
  if (state !== "ok") return { ok: false, why: "no_allowed_list" };
  if (i.allowed.allows(i.sender.id) !== true) return { ok: false, why: "not_on_allowed_list" };
  if (judgedAs(i.sender.type) === "agent") {
    const o = i.originHumanId;
    if (!o || (!isOwner(o) && i.allowed.allows(o) !== true))
      return { ok: false, why: "origin_not_allowed" };
  }
  return { ok: true };
}

export interface PeerInput {
  sender: { id: string; type: string };
  originHumanId?: string | undefined;
  conversationId: string;
  conversationType: "dm" | "group";
  projectDir?: string | undefined;
  wakeId?: string | undefined;
}

export function peerAdmission(i: {
  measured: boolean;
  pinnedOwner: string | undefined;
  allowed: AllowedList | undefined;
  rt: { grantStore?: GrantStore | undefined; store: Store };
  input: PeerInput;
}): PeerVerdict {
  const owner = i.pinnedOwner?.toLowerCase();
  const isOwner = (id: string | undefined, type = "human"): boolean =>
    !!owner && !!id && type === "human" && id.toLowerCase() === owner;
  const asAi = i.input.sender.type !== "human";
  if (isOwner(i.input.sender.id, i.input.sender.type)) return { ok: true, owner: true };
  if (!i.measured) return { ok: false, why: "not_measured_here" };
  if (!i.allowed || i.allowed.allows(i.input.sender.id) === undefined)
    return { ok: false, why: "no_allowed_list" };
  if (i.allowed.allows(i.input.sender.id) !== true)
    return { ok: false, why: "not_on_allowed_list" };
  if (asAi) {
    const o = i.input.originHumanId;
    if (!o || (!isOwner(o) && i.allowed.allows(o) !== true))
      return { ok: false, why: "origin_not_allowed" };
  }
  const gate: GateInput = {
    sender: { id: i.input.sender.id, type: asAi ? "agent" : "human" },
    ...(i.input.originHumanId ? { origin_human_id: i.input.originHumanId } : {}),
    conversation_id: i.input.conversationId,
    conversation_type: i.input.conversationType,
    project_dir: i.input.projectDir,
  };
  const rt = i.rt;
  if (!rt.grantStore || rt.grantStore.read().state === "missing")
    return { ok: false, why: "no_grant" };
  if (!actionAllowed(rt.grantStore, rt.store, i.input.wakeId, gate).allowed)
    return { ok: false, why: "no_grant" };
  return { ok: true, owner: false };
}

export const measuredHostOf = (driver: string | undefined): HostId | undefined =>
  driver === "claude-code" ? "claude-code" : driver === "codex" ? "codex" : undefined;

export function measuredForOthers(o: {
  dataDir: string;
  driver: string | undefined;
  bin: string | undefined;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  rules?: () => ReturnType<HostRulesStore["current"]>;
  versionOf?: (program?: string) => Promise<string | undefined>;
  release?: boolean;
}): OthersMeasured {
  const env = o.env ?? process.env;
  const seam = testOnlyEnv(env, "BAOBOO_TEST_OWN_USE_PLATFORM", o.release);
  if (seam === "darwin" || seam === "win32")
    return Object.assign(async () => true, {
      reason: async () => "own_use_only" as const,
      forProgram: async () => true,
    });
  const host = measuredHostOf(o.driver);
  const now = o.now ?? Date.now;
  let store: HostRulesStore | undefined;
  const rules =
    o.rules ?? (() => (store ??= new HostRulesStore(o.dataDir)).current(new Date(now())));
  const cache = new Map<string, { v: string | undefined; at: number }>();
  const version = async (program?: string): Promise<string | undefined> => {
    if (o.versionOf) {
      const hit = cache.get("seam");
      if (hit && now() - hit.at < 60_000) return hit.v;
      const v = await o.versionOf(program);
      cache.set("seam", { v, at: now() });
      return v;
    }
    const resolved =
      program ??
      (host === "codex"
        ? resolveExecutable(o.bin ?? "codex", env)
        : resolveClaudeProgram(o.bin ?? "claude", env));
    const ident = resolved ? programIdentity(resolved) : undefined;
    if (!resolved || !ident) return undefined;
    const hit = cache.get(ident);
    if (hit && now() - hit.at < 60_000) return hit.v;
    const real = ident.split("\0")[0]!;
    const v = await new Promise<string | undefined>((resolve) => {
      execFile(real, ["--version"], { env, timeout: 10_000 }, (err, stdout) =>
        resolve(err ? undefined : hostVersionOf(String(stdout))),
      );
    });
    const after = programIdentity(resolved);
    if (after !== ident) return undefined;
    cache.set(ident, { v, at: now() });
    return v;
  };
  const verdict = async (program?: string): Promise<UnmeasuredReason | "measured"> => {
    if (!host) return "own_use_only";
    let table;
    try {
      table = rules();
    } catch {
      return "own_use_only";
    }
    if (!HOST_LEVELS.some((l) => (table.levels?.[host]?.[l]?.length ?? 0) > 0))
      return "own_use_only";
    const v = await version(program);
    if (HOST_LEVELS.some((l) => levelVerdict(table, host, l, v) === "listed")) return "measured";
    if (v === undefined) return "unknown";
    return "host_unchecked";
  };
  return Object.assign(async () => (await verdict()) === "measured", {
    reason: async (): Promise<UnmeasuredReason> => {
      const r = await verdict();
      return r === "measured" ? "own_use_only" : r;
    },
    forProgram: async (resolved: string) => (await verdict(resolved)) === "measured",
  });
}

export type UnmeasuredReason = "own_use_only" | "host_unchecked" | "unknown";
export type OthersMeasured = (() => Promise<boolean>) & {
  reason?: () => Promise<UnmeasuredReason>;
  forProgram?: (resolved: string) => Promise<boolean>;
};

export const pinnedOwnerOf = (store: Store): string | undefined => rosterPinnedOwnerOf(store);

export function isPinnedOwnersOwn(
  owner: string | undefined,
  trigger: { sender: { id: string; type: string } } | undefined,
): boolean {
  if (!owner || !trigger) return false;
  return (
    trigger.sender.type === "human" &&
    trigger.sender.id.toLowerCase() === owner
  );
}

export function scheduleOwnerTrigger(w: {
  reason?: string;
  message_id?: string | null;
  schedule?: { owner_id?: string | undefined } | undefined;
}): { sender: { id: string; type: "human" } } | undefined {
  if (w.reason !== "schedule" || w.message_id) return undefined;
  const id = w.schedule?.owner_id;
  return typeof id === "string" && id ? { sender: { id, type: "human" } } : undefined;
}

export async function mayRunForSender(
  rt: { store: Store; othersMeasured?: OthersMeasured | undefined },
  trigger: { sender: { id: string; type: string } } | undefined,
): Promise<
  { run: true } | { run: false; reason: "own_use_only" | "host_unchecked" } | { run: "undecided" }
> {
  const owner = pinnedOwnerOf(rt.store);
  if (isPinnedOwnersOwn(owner, trigger)) return { run: true };
  let reason: UnmeasuredReason;
  try {
    if ((await rt.othersMeasured?.()) ?? false) return { run: true };
    reason = (await rt.othersMeasured?.reason?.()) ?? "own_use_only";
  } catch {
    return { run: "undecided" };
  }
  if (reason === "unknown") return { run: "undecided" };
  if (!owner && (!trigger || judgedAs(trigger.sender.type) === "human"))
    return { run: "undecided" };
  return { run: false, reason };
}

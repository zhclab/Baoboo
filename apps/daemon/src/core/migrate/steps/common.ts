// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { SignedRosterSchema, formatBaobooId } from "@baoboo/protocol";
import { ApiClient } from "../../../api/client.js";
import { DeviceAuth } from "../../../api/auth.js";
import { ConfigStore, serverUrl, type AgentConfig } from "../../config.js";
import { homeOfEnv, hostContext } from "../../host-paths.js";
import { loadDeviceKey, type DeviceKey } from "../../keys.js";
import { verifyRoster } from "../../../session-bind/roster.js";
import { versionInfo } from "../../../version.js";
import { ASK_FOR_FRIENDS } from "../../../tasks/admission.js";
import { isOwnUseOnly } from "../../linux-limit.js";
import type { StepContext } from "../runner.js";

export interface StepDeps {
  platform?: NodeJS.Platform;
  userHome?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
  version?: string;
  cmd?: { command: string; args: string[]; env: Record<string, string> };
  self?: { node: string; script: string };
  askForFriends?: boolean;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

export interface AiRow {
  agent: AgentConfig;
  dir: string;
  storeFile: string;
}

export function aisOf(home: string): AiRow[] {
  const cs = new ConfigStore(home);
  return cs.load().agents.map((agent) => {
    const dir = cs.paths.agentDir(agent.device_id);
    return { agent, dir, storeFile: path.join(dir, "store.db") };
  });
}

export const aiLabel = (a: AgentConfig): string =>
  a.handle ? formatBaobooId(a.handle) : a.actor_id;

export function assertNotHeld(ctx: StepContext, ai: AiRow): void {
  if (ctx.heldAis.includes(ai.agent.device_id))
    throw new Error(
      `another Baoboo keeps ${aiLabel(ai.agent)} online; it is updated once that one stops`,
    );
}

export const userHomeOf = (ctx: StepContext, d: StepDeps): string =>
  d.userHome ?? homeOfEnv(ctx.env) ?? hostContext().home;

export const versionOf = (d: StepDeps): string => d.version ?? versionInfo().version;
export const nowOf = (d: StepDeps): Date => (d.now ?? (() => new Date()))();

export function present(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

export function withStoreRead<T>(file: string, fn: (db: Database.Database) => T): T | undefined {
  if (!present(file)) return undefined;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    return fn(db);
  } finally {
    db.close();
  }
}

export function kvOf(db: Database.Database, key: string): string | undefined {
  const has = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'")
    .get();
  if (!has) return undefined;
  return (
    db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined
  )?.value;
}

export type StoredList =
  | { kind: "none" }
  | { kind: "damaged" }
  | { kind: "ok"; counter: number; roster: string[]; signed: boolean };

export function storedList(db: Database.Database, aiId: string, publicKey: string): StoredList {
  const raw = kvOf(db, "bind.roster");
  if (raw === undefined) return { kind: "none" };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { kind: "damaged" };
  }
  if (v === null) return { kind: "none" };
  if (v && typeof v === "object" && "signature" in v) {
    const p = SignedRosterSchema.safeParse(v);
    if (
      !p.success ||
      p.data.ai_id.toLowerCase() !== aiId.toLowerCase() ||
      p.data.signer_public_key !== publicKey ||
      !verifyRoster(publicKey, p.data)
    )
      return { kind: "damaged" };
    return {
      kind: "ok",
      counter: p.data.counter,
      roster: p.data.roster.map((x) => x.toLowerCase()).sort(),
      signed: true,
    };
  }
  const o = v as { counter?: unknown; roster?: unknown };
  if (
    o &&
    typeof o === "object" &&
    Object.keys(o).every((k) => k === "counter" || k === "roster") &&
    Number.isSafeInteger(o.counter) &&
    (o.counter as number) >= 1 &&
    Array.isArray(o.roster) &&
    o.roster.every((x) => typeof x === "string") &&
    kvOf(db, "bind.roster_signed") !== "1"
  )
    return {
      kind: "ok",
      counter: o.counter as number,
      roster: [...new Set((o.roster as string[]).map((x) => x.toLowerCase()))].sort(),
      signed: false,
    };
  return { kind: "damaged" };
}

export interface StoredBinding {
  host: string;
  nativeSessionId: string;
  workdir: string;
  confirmed: boolean;
  stopped: boolean;
}

export function storedBinding(db: Database.Database): StoredBinding | undefined {
  const raw = kvOf(db, "bind.binding");
  if (raw === undefined) return undefined;
  const v = JSON.parse(raw) as Record<string, unknown> | null;
  if (v === null) return undefined;
  if (
    !v ||
    typeof v !== "object" ||
    typeof v.host !== "string" ||
    typeof v.nativeSessionId !== "string" ||
    typeof v.workdir !== "string"
  )
    throw new Error("the record of the shared conversation cannot be read");
  return {
    host: v.host,
    nativeSessionId: v.nativeSessionId,
    workdir: v.workdir,
    confirmed: v.confirmed === true,
    stopped: !!v.stopped,
  };
}

export function devicePublicKey(ai: AiRow): string {
  return loadDeviceKey(path.join(ai.dir, "device.key")).publicKeyB64;
}
export const deviceKeyOf = (ai: AiRow): DeviceKey => loadDeviceKey(path.join(ai.dir, "device.key"));

export function apiFor(home: string, ai: AiRow, d: StepDeps, env: NodeJS.ProcessEnv): ApiClient {
  const cfg = new ConfigStore(home).load();
  const base = d.fetch ?? fetch;
  const ms = d.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const bounded: typeof fetch = (input, init) =>
    base(input, { ...init, signal: AbortSignal.timeout(ms) });
  const api = new ApiClient({
    baseUrl: serverUrl(cfg, env),
    clientName: `baoboo-daemon/${versionOf(d)}`,
    fetch: bounded,
    maxRetries: 0,
  });
  api.setTokenProvider(new DeviceAuth(api, ai.agent.device_id, deviceKeyOf(ai)));
  return api;
}

export function sha256File(file: string): string | undefined {
  try {
    return sha256(fs.readFileSync(file));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

export const sha256 = (b: Buffer | string): string =>
  crypto.createHash("sha256").update(b).digest("hex");

export function fsyncFileAndDir(file: string): void {
  for (const [p, flags] of [
    [file, "r"],
    [path.dirname(file), "r"],
  ] as const) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(p, flags);
      fs.fsyncSync(fd);
    } catch (e) {
      if (!(process.platform === "win32" && p !== file)) throw e;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}

export function friendsCanGetAsk(d: StepDeps): boolean {
  return !isOwnUseOnly(d.platform ?? process.platform) && (d.askForFriends ?? ASK_FOR_FRIENDS);
}

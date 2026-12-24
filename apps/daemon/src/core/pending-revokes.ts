// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { WORK_FOLDERS_STAY, deleteDataCommand } from "../commands/app-entry.js";
import { localDay, localStamp } from "./local-time.js";
import { HomeChangedError } from "./home-changed.js";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ApiClient } from "../api/client.js";
import { ApiError } from "../api/errors.js";
import { DeviceAuth } from "../api/auth.js";
import { DeviceKeyError, loadDeviceKey } from "./keys.js";
import { withFileLock, withFileLockAsync } from "./lock.js";
import { errorMessage } from "./util.js";

export const PENDING_REVOKES_FILE = "pending-revokes.json";
const KEYS_DIR = "pending-revokes";
export const SELF_REVOKE_REQUEST_MS = 10_000;

const EntrySchema = z.object({
  device_id: z.string().min(1).max(64),
  handle: z.string().max(64),
  server: z.string().url(),
  since: z.string(),
  last_error: z.string().max(300).optional(),
  tries: z.number().int().min(0).optional(),
  next_try_at: z.string().optional(),
  cause: z.string().max(40).optional(),
  key_refusals: z.number().int().min(0).optional(),
  final: z.object({ reason: z.string().max(40), at: z.string() }).optional(),
});
export type PendingRevoke = z.infer<typeof EntrySchema>;
const FileSchema = z.object({ v: z.literal(1), entries: z.array(EntrySchema) });

export const FINAL_REVOKE_REASONS = [
  "unknown_device",
  "key_refused",
  "account_deleted",
  "account_banned",
  "key_lost",
] as const;
export type FinalRevokeReason = (typeof FINAL_REVOKE_REASONS)[number];
export type TransientRevokeCause =
  "offline" | "server" | "account" | "not_confirmed" | "update" | "key_refused" | "other";

export type SelfRevokeResult =
  | { done: true; already: boolean }
  | { done: false; reason: string; final: FinalRevokeReason }
  | { done: false; reason: string; transient: TransientRevokeCause; account?: string };

export const KEY_REFUSALS_FINAL = 3;
export const FINAL_SHOWN_MS = 14 * 24 * 3_600_000;
export const MAX_TRY_WAIT_MS = 6 * 3_600_000;
export const nextTryWaitMs = (tries: number): number =>
  Math.min(10 * 60_000 * 2 ** Math.max(0, tries - 1), MAX_TRY_WAIT_MS);

export function nextTryPending(nextTryAt: string | undefined, nowMs: number): boolean {
  if (!nextTryAt) return false;
  const t = Date.parse(nextTryAt);
  return Number.isFinite(t) && t > nowMs && t - nowMs <= MAX_TRY_WAIT_MS;
}
const nextTryTooFar = (nextTryAt: string, nowMs: number): boolean =>
  Date.parse(nextTryAt) - nowMs > MAX_TRY_WAIT_MS;

const ACCOUNT_RESTORABLE = new Set([
  "account_suspended",
  "account_frozen",
  "account_pending_deletion",
  "terms_required",
]);

export function classifyRevoke(
  e: unknown,
  step: "token" | "remove",
): Exclude<SelfRevokeResult, { done: true }> | { done: true; already: boolean } {
  const reason = errorMessage(e);
  if (!(e instanceof ApiError)) return { done: false, reason, transient: "offline" };
  if (!e.fromServer)
    return {
      done: false,
      reason,
      transient: e.status === 0 ? "offline" : e.status >= 500 ? "server" : "other",
    };
  if (e.code === "device_revoked") return { done: true, already: true };
  if (e.code === "not_found" && step === "token")
    return { done: false, reason, final: "unknown_device" };
  if (e.code === "forbidden") {
    const r = typeof e.details?.reason === "string" ? e.details.reason : "";
    if (r === "account_deleted" || r === "account_banned") return { done: false, reason, final: r };
    if (ACCOUNT_RESTORABLE.has(r)) return { done: false, reason, transient: "account", account: r };
    return { done: false, reason, transient: "other" };
  }
  if (e.code === "unauthenticated" && step === "token")
    return { done: false, reason, transient: "key_refused" };
  if (e.code === "device_not_confirmed") return { done: false, reason, transient: "not_confirmed" };
  if (e.code === "upgrade_required") return { done: false, reason, transient: "update" };
  if (e.status === 0 || e.status >= 500 || e.code === "rate_limited")
    return { done: false, reason, transient: e.status === 0 ? "offline" : "server" };
  return { done: false, reason, transient: "other" };
}

function boundedFetch(base: typeof fetch, ms: number): typeof fetch {
  return (input, init) => {
    const t = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, t]) : t;
    return base(input, { ...init, signal });
  };
}

export async function selfRevoke(o: {
  server: string;
  deviceId: string;
  keyFile: string;
  clientName?: string;
  fetch?: typeof fetch;
  requestMs?: number;
}): Promise<SelfRevokeResult> {
  let key;
  try {
    key = loadDeviceKey(o.keyFile);
  } catch (e) {
    if (e instanceof DeviceKeyError && (e.reason === "missing" || e.reason === "damaged"))
      return {
        done: false,
        reason: "this computer's key for this AI is missing or damaged",
        final: "key_lost",
      };
    return {
      done: false,
      reason: `its key could not be read (${errorMessage(e)})`,
      transient: "other",
    };
  }
  const api = new ApiClient({
    baseUrl: o.server,
    clientName: o.clientName ?? "baoboo-daemon",
    fetch: boundedFetch(o.fetch ?? fetch, o.requestMs ?? SELF_REVOKE_REQUEST_MS),
    maxRetries: 1,
    retryCapMs: 2000,
  });
  const auth = new DeviceAuth(api, o.deviceId, key);
  api.setTokenProvider(auth);
  try {
    await auth.getToken(true);
  } catch (e) {
    return classifyRevoke(e, "token");
  }
  try {
    await api.request("DELETE", "/v1/agents/devices/self", { maxRetries: 1 });
    return { done: true, already: false };
  } catch (e) {
    return classifyRevoke(e, "remove");
  }
}

const filePath = (home: string): string => path.join(home, PENDING_REVOKES_FILE);
const lockPath = (home: string): string => path.join(home, "pending-revokes.lock");
export const pendingKeyFile = (home: string, deviceId: string): string =>
  path.join(home, KEYS_DIR, `${deviceId.replace(/[^A-Za-z0-9-]/g, "_")}.key`);

export function readPendingRevokes(home: string): PendingRevoke[] {
  let text: string;
  try {
    text = fs.readFileSync(filePath(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`Baoboo could not read ${filePath(home)} (${errorMessage(e)})`, { cause: e });
  }
  const parsed = FileSchema.safeParse(safeJson(text));
  if (!parsed.success) throw new Error(`${filePath(home)} is not in a form Baoboo can read`);
  return parsed.data.entries;
}

function safeJson(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

function writeEntries(home: string, entries: PendingRevoke[]): void {
  const file = filePath(home);
  if (entries.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(FileSchema.parse({ v: 1, entries })) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function locked<T>(home: string, fn: () => T): T {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return withFileLock(lockPath(home), fn, 2000);
}

export function queuePendingRevoke(
  home: string,
  e: Omit<PendingRevoke, "since"> & { since?: string },
  keyFile: string,
): void {
  locked(home, () => {
    const dest = pendingKeyFile(home, e.device_id);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(keyFile, dest, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest, 0o600);
    }
    const entries = readPendingRevokes(home).filter((x) => x.device_id !== e.device_id);
    entries.push({ ...e, since: e.since ?? new Date().toISOString() });
    writeEntries(home, entries);
  });
}

async function settle(
  home: string,
  deviceId: string,
  update: PendingRevoke | "done",
  guard?: () => void,
): Promise<void> {
  guard?.();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  await withFileLockAsync(
    lockPath(home),
    () => {
      guard?.();
      const entries = readPendingRevokes(home);
      const next =
        update === "done"
          ? entries.filter((x) => x.device_id !== deviceId)
          : entries.map((x) => (x.device_id === deviceId ? update : x));
      writeEntries(home, next);
      if (update === "done" || update.final)
        fs.rmSync(pendingKeyFile(home, deviceId), { force: true });
    },
    2000,
  );
}

function afterTry(
  entry: PendingRevoke,
  result: Exclude<SelfRevokeResult, { done: true }>,
  now: number,
): PendingRevoke {
  const keyRefusals =
    "transient" in result && result.transient === "key_refused" ? (entry.key_refusals ?? 0) + 1 : 0;
  const final: FinalRevokeReason | undefined =
    "final" in result
      ? result.final
      : keyRefusals >= KEY_REFUSALS_FINAL
        ? "key_refused"
        : undefined;
  const base = { ...entry, last_error: result.reason.slice(0, 300), key_refusals: keyRefusals };
  if (final) {
    const { next_try_at: _n, cause: _c, ...rest } = base;
    void _n;
    void _c;
    return { ...rest, final: { reason: final, at: new Date(now).toISOString() } };
  }
  const tries = (entry.tries ?? 0) + 1;
  const cause =
    "transient" in result
      ? result.transient === "account" && result.account
        ? result.account
        : result.transient
      : "other";
  return {
    ...base,
    tries,
    cause,
    next_try_at: new Date(now + nextTryWaitMs(tries)).toISOString(),
  };
}

export async function flushPendingRevokes(
  home: string,
  o: {
    fetch?: typeof fetch;
    requestMs?: number;
    clientName?: string;
    force?: boolean;
    now?: () => number;
    guard?: () => void;
  } = {},
): Promise<Array<{ entry: PendingRevoke; result: SelfRevokeResult }>> {
  const now = o.now ?? Date.now;
  let entries: PendingRevoke[];
  try {
    entries = readPendingRevokes(home);
  } catch {
    return [];
  }
  const old = entries.filter((e) => e.final && now() - Date.parse(e.final.at) > FINAL_SHOWN_MS);
  for (const e of old)
    try {
      await settle(home, e.device_id, "done", o.guard);
    } catch (e2) {
      if (e2 instanceof HomeChangedError) throw e2;
    }
  const out: Array<{ entry: PendingRevoke; result: SelfRevokeResult }> = [];
  for (const entry of entries) {
    if (entry.final) continue;
    if (!o.force && nextTryPending(entry.next_try_at, now())) continue;
    let result: SelfRevokeResult = await selfRevoke({
      server: entry.server,
      deviceId: entry.device_id,
      keyFile: pendingKeyFile(home, entry.device_id),
      fetch: o.fetch,
      requestMs: o.requestMs,
      clientName: o.clientName,
    });
    try {
      const next = result.done ? "done" : afterTry(entry, result, now());
      await settle(home, entry.device_id, next, o.guard);
      if (next !== "done" && next.final && !result.done && !("final" in result))
        result = {
          done: false,
          reason: result.reason,
          final: next.final.reason as FinalRevokeReason,
        };
    } catch (e3) {
      if (e3 instanceof HomeChangedError) throw e3;
    }
    out.push({ entry, result });
  }
  return out;
}

export function finalRevokeLine(reason: string): string {
  switch (reason) {
    case "unknown_device":
      return "Baoboo no longer knows this computer for this AI, so there was nothing left to remove. If the Baoboo app still lists this computer under it, remove it there.";
    case "key_refused":
      return "Baoboo refused the removal signed with this computer's key (the key no longer matches). Remove this computer under it in the Baoboo app.";
    case "key_lost":
      return "This computer's key for this AI is missing or damaged, so this computer could not tell Baoboo itself. Remove this computer under it in the Baoboo app.";
    case "account_deleted":
      return `The Baoboo account that owned this AI is deleted. Copies of its chats are still saved on this computer. ${WORK_FOLDERS_STAY} To remove the rest, run: ${deleteDataCommand()}.`;
    case "account_banned":
      return "The Baoboo account that owns this AI is banned, so this computer cannot remove itself. If the ban is lifted, remove this computer under it in the Baoboo app.";
    default:
      return "Baoboo refused the removal for good. Check this computer under that AI in the Baoboo app.";
  }
}

function waitingLine(cause: string | undefined): string {
  switch (cause) {
    case "offline":
      return "Baoboo could not be reached";
    case "server":
      return "Baoboo had a problem on its side";
    case "account_suspended":
      return "your Baoboo account is suspended: open the Baoboo app";
    case "account_frozen":
      return "your Baoboo account is frozen: open the Baoboo app";
    case "account_pending_deletion":
      return "your Baoboo account is scheduled for deletion: open the Baoboo app to cancel that, or let it finish";
    case "terms_required":
      return "accept the Terms in the Baoboo app";
    case "not_confirmed":
      return "this computer was never approved for this AI in the Baoboo app: remove this computer under that AI there (or approve it, and Baoboo finishes the removal)";
    case "update":
      return "Baoboo needs a newer version on this computer: update Baoboo";
    case "key_refused":
      return "Baoboo did not accept this computer's key this time";
    default:
      return "Baoboo couldn't finish it yet; it tries again by itself. If this stays, run:\n  baoboo doctor";
  }
}

export function pendingRevokeLines(home: string, format: (handle: string) => string): string[] {
  let entries: PendingRevoke[];
  try {
    entries = readPendingRevokes(home);
  } catch (e) {
    return [
      `Baoboo can't read its list of AIs you removed (${errorMessage(e)}). If an AI you removed is still listed for this computer in the Baoboo app, remove this computer under that AI there.`,
    ];
  }
  return entries.map((e) =>
    e.final
      ? `${format(e.handle)}: removed from this computer. ${finalRevokeLine(e.final.reason)} Baoboo stopped retrying this removal on ${localDay(e.final.at)}. If the key file is still at ${pendingKeyFile(home, e.device_id)}, email info@heybaoboo.com for help removing it.`
      : e.cause
        ? `${format(e.handle)}: removed from this computer. Baoboo hasn't confirmed it yet: ${waitingLine(e.cause)}. ${
            e.next_try_at &&
            !nextTryTooFar(
              e.next_try_at,
              Date.now(),
            )
              ? `Next try ${localStamp(e.next_try_at)}`
              : "It tries again while Baoboo runs"
          }. Until then, a copy of this computer's key for it stays in ${pendingKeyFile(home, e.device_id)}`
        : `${format(e.handle)}: removed from this computer. Baoboo hasn't confirmed it yet; it tries again while Baoboo runs${
            e.last_error ? ` (last try: ${e.last_error})` : ""
          }. Until then, a copy of this computer's key for it stays in ${pendingKeyFile(home, e.device_id)}`,
  );
}

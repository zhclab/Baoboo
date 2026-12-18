// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ApiClient } from "../api/client.js";
import { serverSays } from "../api/errors.js";
import { ConfigStore } from "./config.js";
import { readLock } from "./lock.js";
import { claudeConfigDir } from "./host-config.js";
import { askForkIdsOf, purgeAskForks, removeMarksOf } from "./local-leftovers.js";
import { purgeAiFromBackups } from "./migrate/data-schema.js";
import { readPendingRevokes, selfRevoke } from "./pending-revokes.js";
import { PairUndoResponseSchema } from "@baoboo/protocol";

export const PAIRING_NOTE = "pairing.json";
export const REMOVING_NOTE = "removing.json";

const PairingNote = z.object({
  v: z.literal(1),
  kind: z.enum(["code", "token"]),
  server: z.string(),
  pid: z.number(),
  pair_request_id: z.string().optional(),
  poll_secret: z.string().optional(),
  device_id: z.string().optional(),
});
export type PairingNoteT = z.infer<typeof PairingNote>;

const RemovingNote = z.object({
  v: z.literal(1),
  actor_id: z.string(),
  handle: z.string(),
  device_id: z.string(),
  fork_ids: z.array(z.string()),
  confirmed: z.boolean(),
});
export type RemovingNoteT = z.infer<typeof RemovingNote>;

export const PAIRING_WINDOW_MS = 15 * 60_000;
const ageOf = (dir: string, name: string): number => {
  try {
    return Date.now() - fs.statSync(path.join(dir, name)).mtimeMs;
  } catch {
    return 0;
  }
};

const alive = (pid: number): boolean => {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

function writeNote(dir: string, name: string, note: unknown): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(note));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function readNote<T>(dir: string, name: string, schema: z.ZodType<T>): T | "bad" | undefined {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, name), "utf8");
  } catch {
    return undefined;
  }
  try {
    const r = schema.safeParse(JSON.parse(text));
    return r.success ? r.data : "bad";
  } catch {
    return "bad";
  }
}

export function writePairingNote(dir: string, note: Omit<PairingNoteT, "v" | "pid">): void {
  writeNote(dir, PAIRING_NOTE, { v: 1, pid: process.pid, ...note });
}
export function clearPairingNote(dir: string): void {
  fs.rmSync(path.join(dir, PAIRING_NOTE), { force: true });
}
export function writeRemovingNote(dir: string, note: Omit<RemovingNoteT, "v">): void {
  writeNote(dir, REMOVING_NOTE, { v: 1, ...note });
}
export function updateRemovingNote(dir: string, patch: Partial<Omit<RemovingNoteT, "v">>): void {
  const cur = readNote(dir, REMOVING_NOTE, RemovingNote);
  if (!cur || cur === "bad") return;
  writeNote(dir, REMOVING_NOTE, { ...cur, ...patch });
}

export function finishRemoval(
  home: string,
  dir: string,
  note: RemovingNoteT,
  o: { env?: NodeJS.ProcessEnv; guard?: () => void } = {},
): {
  forks: { unreadable: boolean };
  notRemoved: string[];
  backupsLeft: string[];
  marksLeft: string[];
} {
  const guard = o.guard ?? ((): void => undefined);
  const env = o.env ?? process.env;
  const forks = askForkIdsOf(dir);
  const ids = [...new Set([...note.fork_ids, ...forks.ids])];
  guard();
  const notRemoved = purgeAskForks(claudeConfigDir(env), ids);
  guard();
  const marksLeft = note.confirmed ? removeMarksOf(note.actor_id, { env }) : [];
  guard();
  const backupsLeft = purgeAiFromBackups(home, note.device_id);
  guard();
  fs.rmSync(dir, { recursive: true, force: true });
  return { forks: { unreadable: forks.unreadable }, notRemoved, backupsLeft, marksLeft };
}

export interface FinishOptions {
  expired?: boolean;
  api?: ApiClient;
  fetch?: typeof fetch;
  requestMs?: number;
  clientName?: string;
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
}
export interface FinishResult {
  removed: string[];
  undone: number;
}

function keptNow(home: string, deviceId: string): boolean | undefined {
  try {
    return new ConfigStore(home).load().agents.some((a) => a.device_id === deviceId);
  } catch {
    return undefined;
  }
}

export async function finishInterrupted(
  home: string,
  o: FinishOptions = {},
): Promise<FinishResult> {
  const res: FinishResult = { removed: [], undone: 0 };
  const agentsDir = path.join(home, "agents");
  let names: string[];
  try {
    names = fs.readdirSync(agentsDir);
  } catch {
    return res;
  }
  let kept: Set<string>;
  try {
    kept = new Set(new ConfigStore(home).load().agents.map((a) => a.device_id));
  } catch {
    return res;
  }
  for (const name of names) {
    const dir = path.join(agentsDir, name);
    try {
      const keptAgain = kept.has(name) ? keptNow(home, name) : undefined;
      if (kept.has(name) && keptAgain === undefined) continue;
      if (kept.has(name) && keptAgain) {
        if (readNote(dir, PAIRING_NOTE, PairingNote) !== undefined) clearPairingNote(dir);
        if (readNote(dir, REMOVING_NOTE, RemovingNote) !== undefined)
          fs.rmSync(path.join(dir, REMOVING_NOTE), { force: true });
        continue;
      }
      const rm = readNote(dir, REMOVING_NOTE, RemovingNote);
      if (rm && rm !== "bad") {
        if (readLock(path.join(dir, "engine.lock"))) continue;
        const confirmed =
          rm.confirmed || !readPendingRevokes(home).some((p) => p.device_id === rm.device_id);
        finishRemoval(home, dir, { ...rm, confirmed }, { env: o.env });
        res.removed.push(rm.handle);
        continue;
      }
      const pn = readNote(dir, PAIRING_NOTE, PairingNote);
      if (pn === "bad") {
        if (name.startsWith("pending-")) fs.rmSync(dir, { recursive: true, force: true });
        continue;
      }
      if (!pn) {
        if (name.startsWith("pending-") && fs.readdirSync(dir).every((f) => f === "device.key"))
          if (!fresh(dir)) fs.rmSync(dir, { recursive: true, force: true });
        continue;
      }
      const expired = ageOf(dir, PAIRING_NOTE) > PAIRING_WINDOW_MS;
      if (!expired && pn.pid !== process.pid && alive(pn.pid)) continue;
      if (!expired && pn.pid === process.pid) continue;
      if (await takeBack(dir, name, pn, { ...o, expired })) {
        fs.rmSync(dir, { recursive: true, force: true });
        res.undone++;
      }
    } catch {
    }
  }
  return res;
}

const fresh = (dir: string): boolean => {
  try {
    return Date.now() - fs.statSync(dir).mtimeMs < 60_000;
  } catch {
    return false;
  }
};

export async function takeBack(
  dir: string,
  name: string,
  pn: PairingNoteT,
  o: FinishOptions,
): Promise<boolean> {
  const clientName = o.clientName ?? "baoboo-daemon";
  if (pn.kind === "code" && pn.pair_request_id && pn.poll_secret) {
    const api =
      o.api ??
      new ApiClient({
        baseUrl: pn.server,
        clientName,
        fetch: o.fetch,
        maxRetries: 1,
        retryCapMs: 2000,
      });
    try {
      await api.request("POST", "/v1/agents/pair/undo", {
        auth: false,
        body: { v: 1, pair_request_id: pn.pair_request_id, poll_secret: pn.poll_secret },
        schema: PairUndoResponseSchema,
        maxRetries: 1,
      });
      return true;
    } catch (e) {
      return serverSays(e, "not_found");
    }
  }
  const deviceId = pn.device_id ?? (name.startsWith("pending-") ? undefined : name);
  if (!deviceId) return true;
  const r = await selfRevoke({
    server: pn.server,
    deviceId,
    keyFile: path.join(dir, "device.key"),
    fetch: o.fetch,
    requestMs: o.requestMs,
    clientName,
  });
  if (o.expired && !r.done && "transient" in r && r.transient === "not_confirmed") return true;
  return r.done || "final" in r;
}

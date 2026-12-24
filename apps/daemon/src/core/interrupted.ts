// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ApiClient } from "../api/client.js";
import { driveAway, gone } from "./drive.js";
import { serverSays } from "../api/errors.js";
import { ConfigStore, workspacesDir } from "./config.js";
import { Store } from "./store.js";
import { BindStore } from "../session-bind/bind-store.js";
import { restoreEffectsReport, type EffectsReport } from "../session-bind/effects.js";
import {
  owedFiles,
  owedFixes,
  remembered,
  settleOwed,
  type OwedRestore,
} from "../session-bind/owed-restore.js";
import { FOLDER_RULES_FILE, folderEntry } from "../session-bind/folder-rules.js";
import { readLock } from "./lock.js";
import { claudeConfigDir } from "./host-config.js";
import { askForkIdsOf, purgeAskForks, removeCliHomes, removeMarksOf } from "./local-leftovers.js";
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
  ended: z.boolean().optional(),
});
export type PairingNoteT = z.infer<typeof PairingNote>;

const Share = z.object({
  workdir: z.string(),
  restore: z.object({
    instructions: z
      .object({ file: z.string(), createdFile: z.boolean(), holder: z.string().optional() })
      .optional(),
    permissions: z
      .object({
        file: z.string(),
        createdFile: z.boolean(),
        createdDir: z.boolean().optional(),
        rules: z.array(z.string()),
      })
      .optional(),
  }),
});
type ShareT = z.infer<typeof Share>;

const Owed = z.array(
  z.object({
    workdir: z.string(),
    permissions: Share.shape.restore.shape.permissions,
    instructions: Share.shape.restore.shape.instructions,
  }),
);

const RemovingNote = z.object({
  v: z.literal(1),
  actor_id: z.string(),
  handle: z.string(),
  device_id: z.string(),
  fork_ids: z.array(z.string()),
  confirmed: z.boolean(),
  share: Share.optional(),
  owed: Owed.optional(),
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

const notThere = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === "ENOENT";

function readNote<T>(
  dir: string,
  name: string,
  schema: z.ZodType<T>,
): T | "bad" | "unread" | undefined {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, name), "utf8");
  } catch (e) {
    return notThere(e) ? undefined : "unread";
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
export function endPairingNote(dir: string): void {
  const cur = readNote(dir, PAIRING_NOTE, PairingNote);
  if (!cur || typeof cur === "string") return;
  try {
    writeNote(dir, PAIRING_NOTE, { ...cur, ended: true });
  } catch {
  }
}
export function clearPairingNote(dir: string): void {
  try {
    fs.rmSync(path.join(dir, PAIRING_NOTE), { force: true });
  } catch {
  }
}
export function writeRemovingNote(dir: string, note: Omit<RemovingNoteT, "v">): void {
  writeNote(dir, REMOVING_NOTE, { v: 1, ...note });
}
export function updateRemovingNote(dir: string, patch: Partial<Omit<RemovingNoteT, "v">>): void {
  const cur = readNote(dir, REMOVING_NOTE, RemovingNote);
  if (!cur || typeof cur === "string") return;
  writeNote(dir, REMOVING_NOTE, { ...cur, ...patch });
}

function withBindStore<T>(dir: string, run: (bs: BindStore) => T): T | undefined {
  let store: Store | undefined;
  try {
    store = new Store(path.join(dir, "store.db"));
    return run(new BindStore(store));
  } catch {
    return undefined;
  } finally {
    store?.close();
  }
}

interface Records {
  share?: ShareT;
  owed: OwedRestore[];
}

function recordsOf(dir: string): Records | "unread" {
  try {
    fs.lstatSync(path.join(dir, "store.db"));
  } catch (e) {
    return notThere(e) ? { owed: [] } : "unread";
  }
  const read = withBindStore(dir, (bs): Records | "unread" => {
    if (bs.damaged()) return "unread";
    const binding = bs.getBinding();
    const share = Share.safeParse(binding);
    const owed = Owed.safeParse(bs.getOwed());
    if ((binding && !share.success) || !owed.success) return "unread";
    return { share: share.data, owed: owed.data };
  });
  return read ?? "unread";
}

function retryOwed(
  home: string,
  actorId: string,
  owed: OwedRestore[],
): { owed: OwedRestore[]; moved: string[] } {
  const r = settleOwed(owed, { home, ai: actorId.toLowerCase() });
  return { owed: r.owed, moved: movedLines(r.moved) };
}

const movedLines = (o: OwedRestore[]): string[] => owedFixes(o).map((f) => `${f.file}: ${f.edit}`);

const aiFolders = (home: string): string[] => {
  try {
    return fs.readdirSync(path.join(home, "agents"));
  } catch {
    return [];
  }
};

interface Tidied {
  handle: string;
  left: EffectsReport["left"];
  owed: OwedRestore[];
  moved: string[];
}

export function tidyOwed(
  home: string,
  known: ReadonlyArray<{ handle: string; device_id: string; actor_id: string }>,
): Tidied[] {
  const res: Tidied[] = [];
  for (const n of aiFolders(home)) {
    const dir = path.join(home, "agents", n);
    const read = readNote(dir, REMOVING_NOTE, RemovingNote);
    const note = typeof read === "string" ? undefined : read;
    const ai = note ?? known.find((a) => a.device_id === n);
    const records = recordsOf(dir);
    const owed = note?.owed ?? (records === "unread" ? [] : records.owed);
    if (!ai || owed.length === 0) continue;
    let still = owed;
    let moved: string[] = [];
    const save = (): void => {
      withBindStore(dir, (bs) => bs.setOwed(still));
      if (note) writeNote(dir, REMOVING_NOTE, { ...note, owed: still });
    };
    try {
      const ctx = { home, ai: ai.actor_id.toLowerCase() };
      still = remembered(owed, ctx);
      save();
      ({ owed: still, moved } = retryOwed(home, ai.actor_id, still));
      save();
    } catch {
    }
    if (still.length + moved.length > 0)
      res.push({ handle: ai.handle, left: owedFixes(still), owed: still, moved });
  }
  return res;
}

function unshare(home: string, actorId: string, share: ShareT): EffectsReport["left"] {
  const restore = share.restore as Parameters<typeof restoreEffectsReport>[0]["restore"];
  return restoreEffectsReport({ restore }, { home, ai: actorId.toLowerCase() }).left;
}

function awayFiles(share: ShareT): EffectsReport["left"] {
  const all = owedFixes([{ workdir: share.workdir, ...share.restore } as OwedRestore]);
  return all.filter((f) => driveAway(f.file));
}

export function eraseOutside(
  home: string,
  ai: { handle: string; device_id: string },
  forkIds: readonly string[],
  claudeDir: string,
): { homesLeft: string[]; notRemoved: string[] } {
  const cfg = new ConfigStore(home).load();
  const again = cfg.agents.some((a) => a.handle === ai.handle && a.device_id !== ai.device_id);
  return {
    notRemoved: purgeAskForks(claudeDir, forkIds),
    homesLeft: removeCliHomes(workspacesDir(cfg), again ? "" : ai.handle, ai.device_id),
  };
}

export function boundFiles(home: string): Set<string> | undefined {
  const files = new Set<string>();
  for (const n of aiFolders(home)) {
    const records = recordsOf(path.join(home, "agents", n));
    if (records === "unread") return undefined;
    const r = records.share?.restore as Omit<OwedRestore, "workdir"> | undefined;
    for (const f of [r?.permissions?.file, r?.instructions?.file]) if (f) files.add(f);
  }
  return files;
}

export function eraseAllOutside(
  home: string,
  known: ReadonlyArray<{ handle: string; device_id: string; actor_id: string }>,
  claudeDir: string,
  keep: (owed: OwedRestore[]) => void,
): string[] {
  const agents = path.join(home, "agents");
  const byDevice = new Map(known.map((a) => [a.device_id, a]));
  const notes = new Map<string, RemovingNoteT>();
  const left: string[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(agents);
  } catch (e) {
    if (!notThere(e)) left.push(agents);
  }
  for (const n of names) {
    const note = readNote(path.join(agents, n), REMOVING_NOTE, RemovingNote);
    if (typeof note === "string" && !byDevice.has(n))
      left.push(path.join(agents, n, REMOVING_NOTE));
    if (!note || typeof note === "string") continue;
    byDevice.set(note.device_id, note);
    notes.set(note.device_id, note);
  }
  for (const a of byDevice.values()) {
    const dir = path.join(agents, a.device_id);
    const note = notes.get(a.device_id);
    const records = recordsOf(dir);
    const share = note?.share ?? (records === "unread" ? undefined : records.share);
    const mine = [
      ...(share ? [{ workdir: share.workdir, ...share.restore } as OwedRestore] : []),
      ...(note?.owed ?? (records === "unread" ? [] : records.owed)),
    ];
    if (mine.length > 0) {
      const ctx = { home, ai: a.actor_id.toLowerCase() };
      try {
        try {
          for (const o of mine) if (o.permissions) folderEntry(ctx, o.permissions.file);
        } catch (e) {
          left.push(path.join(home, FOLDER_RULES_FILE));
          throw e;
        }
        const all = remembered(mine, ctx);
        keep(all);
        settleOwed(all, ctx);
      } catch {
        left.push(...owedFiles(mine));
      }
    }
    const own = askForkIdsOf(dir);
    if (own.unreadable || records === "unread") left.push(path.join(dir, "store.db"));
    const r = eraseOutside(home, a, [...(note?.fork_ids ?? []), ...own.ids], claudeDir);
    left.push(
      ...r.homesLeft,
      ...r.notRemoved.map((i) => path.join(claudeDir, "projects", "*", `${i}.jsonl`)),
    );
  }
  return left;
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
  homesLeft: string[];
  shareLeft: EffectsReport["left"];
  unshared?: string;
  moved: string[];
  left: string[];
} {
  const guard = o.guard ?? ((): void => undefined);
  const env = o.env ?? process.env;
  const claudeDir = claudeConfigDir(env);
  const forks = askForkIdsOf(dir);
  const ids = [...new Set([...note.fork_ids, ...forks.ids])];
  const records = recordsOf(dir);
  const unread = forks.unreadable || records === "unread";
  const ctx = { home, ai: note.actor_id.toLowerCase() };
  let share = note.share ?? (records === "unread" ? undefined : records.share);
  let owed = note.owed ?? (records === "unread" ? [] : records.owed);
  if (share) {
    const [mine] = remembered([{ workdir: share.workdir, ...share.restore }], ctx);
    const { workdir, ...restore } = mine!;
    share = { workdir, restore };
  }
  owed = remembered(owed, ctx);
  guard();
  if (share || owed.length > 0)
    try {
      writeNote(dir, REMOVING_NOTE, { ...note, fork_ids: ids, share, owed });
    } catch {
    }
  const shareLeft = share ? [...unshare(home, note.actor_id, share), ...awayFiles(share)] : [];
  const cleaned =
    share &&
    shareLeft.length === 0 &&
    (share.restore.instructions !== undefined || share.restore.permissions !== undefined);
  const retried = retryOwed(home, note.actor_id, owed);
  owed = retried.owed;
  const moved = [
    ...(share && gone(share.workdir) && !driveAway(share.workdir)
      ? movedLines([{ workdir: share.workdir, ...share.restore } as OwedRestore])
      : []),
    ...retried.moved,
  ];
  for (const f of owedFixes(owed)) if (!shareLeft.some((l) => l.file === f.file)) shareLeft.push(f);
  guard();
  const { homesLeft, notRemoved } = eraseOutside(home, note, ids, claudeDir);
  guard();
  const marksLeft = note.confirmed ? removeMarksOf(note.actor_id, { env }) : [];
  guard();
  const backupsLeft = purgeAiFromBackups(home, note.device_id);
  guard();
  const left = [
    ...homesLeft,
    ...notRemoved.map((i) => path.join(claudeDir, "projects", "*", `${i}.jsonl`)),
    ...marksLeft,
    ...backupsLeft,
    ...shareLeft.map((l) => l.file),
    ...(unread ? [path.join(dir, "store.db")] : []),
  ];
  try {
    if (left.length > 0)
      writeNote(dir, REMOVING_NOTE, {
        ...note,
        fork_ids: ids,
        share: shareLeft.length > 0 ? share : undefined,
        owed: owed.length > 0 ? owed : undefined,
      });
    for (const n of fs.readdirSync(dir))
      if (n !== REMOVING_NOTE && !(unread && n.startsWith("store.db")))
        fs.rmSync(path.join(dir, n), { recursive: true, force: true });
    if (left.length === 0) fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    if (!notThere(e)) left.push(dir);
  }
  return {
    forks: { unreadable: unread },
    notRemoved,
    backupsLeft,
    marksLeft,
    homesLeft,
    shareLeft,
    moved,
    ...(cleaned && share ? { unshared: share.workdir } : {}),
    left,
  };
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
  left: Array<{ handle: string; paths: string[] }>;
  undone: number;
}

function keptNow(home: string, deviceId: string): boolean | undefined {
  try {
    return new ConfigStore(home).load().agents.some((a) => a.device_id === deviceId);
  } catch {
    return undefined;
  }
}

export const stillThereLine = (name: string, paths: readonly string[]): string =>
  `Baoboo couldn't remove everything of ${name} yet:\n  ${paths.join("\n  ")}\nBaoboo tries again the next time it starts.`;

export async function finishInterrupted(
  home: string,
  o: FinishOptions = {},
): Promise<FinishResult> {
  const res: FinishResult = { removed: [], left: [], undone: 0 };
  const agentsDir = path.join(home, "agents");
  let names: string[];
  try {
    names = fs.readdirSync(agentsDir);
  } catch (e) {
    if (!notThere(e)) res.left.push({ handle: "", paths: [agentsDir] });
    return res;
  }
  for (const name of names) {
    const dir = path.join(agentsDir, name);
    let removing = "";
    try {
      const kept = keptNow(home, name);
      if (kept === undefined) continue;
      if (kept) {
        if (readNote(dir, PAIRING_NOTE, PairingNote) !== undefined) clearPairingNote(dir);
        if (readNote(dir, REMOVING_NOTE, RemovingNote) !== undefined)
          fs.rmSync(path.join(dir, REMOVING_NOTE), { force: true });
        continue;
      }
      const rm = readNote(dir, REMOVING_NOTE, RemovingNote);
      if (typeof rm === "string") {
        res.left.push({ handle: "", paths: [path.join(dir, REMOVING_NOTE)] });
        continue;
      }
      if (rm) {
        removing = rm.handle;
        if (readLock(path.join(dir, "engine.lock"))) continue;
        const confirmed =
          rm.confirmed || !readPendingRevokes(home).some((p) => p.device_id === rm.device_id);
        const { left } = finishRemoval(home, dir, { ...rm, confirmed }, { env: o.env });
        if (left.length === 0) res.removed.push(rm.handle);
        else res.left.push({ handle: rm.handle, paths: left });
        continue;
      }
      const pn = readNote(dir, PAIRING_NOTE, PairingNote);
      if (pn === "unread") continue;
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
      if (!expired && !pn.ended && alive(pn.pid)) continue;
      if (await takeBack(dir, name, pn, { ...o, expired })) {
        if (keptNow(home, name) !== false) continue;
        fs.rmSync(dir, { recursive: true, force: true });
        res.undone++;
      }
    } catch {
      if (removing) res.left.push({ handle: removing, paths: [dir] });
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
      const r = await api.request("POST", "/v1/agents/pair/undo", {
        auth: false,
        body: { v: 1, pair_request_id: pn.pair_request_id, poll_secret: pn.poll_secret },
        schema: PairUndoResponseSchema,
        maxRetries: 1,
      });
      return r.data.undone !== "nothing" || o.expired === true;
    } catch (e) {
      if (!serverSays(e, "not_found")) return false;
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

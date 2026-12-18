// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { MIGRATION_ORIGINS, type MigrationOrigin } from "@baoboo/protocol";
import { Store } from "../../store.js";
import { RosterStore } from "../../../session-bind/roster.js";
import { ownUseOnlySentence, isOwnUseOnly } from "../../linux-limit.js";
import { defaultAnchors } from "../../../session-bind/roster-anchor.js";
import { readJsonRecord, writeJsonAtomic } from "../data-version.js";
import type { MigrationStep, StepContext } from "../runner.js";
import {
  aisOf,
  assertNotHeld,
  deviceKeyOf,
  devicePublicKey,
  friendsCanGetAsk,
  aiLabel,
  kvOf,
  nowOf,
  present,
  storedBinding,
  storedList,
  withStoreRead,
  type AiRow,
  type StepDeps,
} from "./common.js";

export const OLD_LIST_FILE = "migration-old-list.json";
export const oldListPath = (ai: AiRow): string => path.join(ai.dir, OLD_LIST_FILE);

const Id = z.string().min(1).max(64);
export const OldListSchema = z.strictObject({
  v: z.literal(1),
  generation: z.int().min(1),
  ai_id: Id,
  device_id: Id,
  list_state: z.enum(["ok", "missing", "damaged", "rolled_back"]),
  retired_counter: z.int().min(0),
  entries: z.array(z.strictObject({ actor_id: Id, origin: z.enum(MIGRATION_ORIGINS) })).max(500),
  source: z
    .strictObject({ host: z.string(), native_session_id: z.string(), project_dir: z.string() })
    .nullable(),
  owner_id: Id.nullable(),
  at: z.string(),
});
export type OldList = z.infer<typeof OldListSchema>;

export function readOldList(ai: AiRow): OldList | undefined {
  const r = readJsonRecord(oldListPath(ai), OldListSchema);
  if (r.kind === "absent") return undefined;
  if (r.kind === "damaged") throw new Error(`${r.file} ${r.why}`);
  return r.record;
}

function markOf(ai: AiRow, publicKey: string): number {
  const id = `${ai.agent.actor_id}.${crypto.createHash("sha256").update(publicKey).digest("hex").slice(0, 16)}`;
  let m = 0;
  for (const a of defaultAnchors(ai.storeFile, id)) m = Math.max(m, a.read() ?? 0);
  return m;
}

export function originsOf(
  db: import("better-sqlite3").Database,
  ids: readonly string[],
): Map<string, MigrationOrigin> {
  const out = new Map<string, MigrationOrigin>(ids.map((id) => [id, "none"]));
  const has = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'roster_audit'")
    .get();
  if (!has) return out;
  const rows = db.prepare("SELECT how, added FROM roster_audit ORDER BY id").all() as Array<{
    how: string;
    added: string;
  }>;
  for (const r of rows) {
    let added: unknown;
    try {
      added = JSON.parse(r.added);
    } catch {
      continue;
    }
    if (!Array.isArray(added)) continue;
    const how = (MIGRATION_ORIGINS as readonly string[]).includes(r.how)
      ? (r.how as MigrationOrigin)
      : "none";
    for (const a of added) {
      const id = String(a).toLowerCase();
      if (out.has(id)) out.set(id, how);
    }
  }
  return out;
}

type ListNow = {
  state: OldList["list_state"];
  counter: number;
  roster: string[];
  mark: number;
};

function listNow(ai: AiRow, publicKey: string): ListNow {
  const mark = markOf(ai, publicKey);
  const l = withStoreRead(ai.storeFile, (db) => storedList(db, ai.agent.actor_id, publicKey)) ?? {
    kind: "none" as const,
  };
  if (l.kind === "damaged") return { state: "damaged", counter: 0, roster: [], mark };
  if (l.kind === "none")
    return { state: mark > 0 ? "rolled_back" : "missing", counter: 0, roster: [], mark };
  if (l.counter < mark) return { state: "rolled_back", counter: l.counter, roster: l.roster, mark };
  return { state: "ok", counter: l.counter, roster: l.roster, mark };
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

function recordHolds(ai: AiRow, publicKey: string): boolean {
  const rec = readOldList(ai);
  if (!rec || rec.ai_id !== ai.agent.actor_id || rec.device_id !== ai.agent.device_id) return false;
  const now = listNow(ai, publicKey);
  if (now.state !== "ok") return now.state === rec.list_state;
  const old = now.roster;
  if (rec.list_state === "ok" && now.counter === rec.retired_counter)
    return sameSet(
      old,
      rec.entries.map((e) => e.actor_id),
    );
  return old.length === 0 && (now.counter > rec.retired_counter || nothingToRetire(rec));
}

const nothingToRetire = (rec: OldList): boolean =>
  rec.entries.length === 0 && (rec.list_state === "ok" || rec.list_state === "missing");

export function oldListStep(d: StepDeps): MigrationStep {
  return {
    id: "old-list",
    thing: "your earlier list of allowed people",
    needs: ["backup"],
    verify: (ctx) =>
      aisOf(ctx.home).every((ai) => !hasKey(ai) || recordHolds(ai, devicePublicKey(ai))),
    run: (ctx) => {
      for (const ai of aisOf(ctx.home)) {
        if (!hasKey(ai)) continue;
        const pub = devicePublicKey(ai);
        if (recordHolds(ai, pub)) continue;
        assertNotHeld(ctx, ai);
        const prev = readOldListSafe(ai);
        const now = listNow(ai, pub);
        const { origins, binding, owner } = withStoreRead(ai.storeFile, (db) => ({
          origins: originsOf(db, now.roster),
          binding: storedBinding(db),
          owner: kvOf(db, "bind.owner_id")?.toLowerCase() || undefined,
        })) ?? {
          origins: new Map<string, MigrationOrigin>(),
          binding: undefined,
          owner: undefined,
        };
        const rec: OldList = {
          v: 1,
          generation: (prev?.generation ?? 0) + 1,
          ai_id: ai.agent.actor_id,
          device_id: ai.agent.device_id,
          list_state: now.state,
          retired_counter: now.state === "ok" ? now.counter : now.mark,
          entries: now.roster.map((actor_id) => ({
            actor_id,
            origin: origins.get(actor_id) ?? "none",
          })),
          source:
            binding?.confirmed && !binding.stopped
              ? {
                  host: binding.host,
                  native_session_id: binding.nativeSessionId,
                  project_dir: binding.workdir,
                }
              : null,
          owner_id: owner ?? ai.agent.owner?.actor_id.toLowerCase() ?? null,
          at: nowOf(d).toISOString(),
        };
        if (prev && rec.entries.length) {
          const before = new Set(prev.entries.map((e) => e.actor_id));
          const added = rec.entries.filter((e) => !before.has(e.actor_id)).length;
          if (added) ctx.review("old_list_added", oldListAddedLine(added, aiLabel(ai.agent), d));
        }
        writeJsonAtomic(oldListPath(ai), OldListSchema.parse(rec), {
          crashName: `old-list-${ai.agent.device_id}`,
          env: ctx.env,
        });
        ctx.crash(`recorded-${ai.agent.device_id}`);
      }
    },
  };
}

function readOldListSafe(ai: AiRow): OldList | undefined {
  try {
    return readOldList(ai);
  } catch {
    return undefined;
  }
}

const hasKey = (ai: AiRow): boolean => present(path.join(ai.dir, "device.key"));

export function retired(ai: AiRow, pub: string): boolean {
  const rec = readOldList(ai);
  if (!rec) return false;
  const now = listNow(ai, pub);
  if (rec.list_state === "missing" && now.state === "missing") return true;
  if (now.state !== "ok") return false;
  return now.roster.length === 0 && (now.counter > rec.retired_counter || nothingToRetire(rec));
}

export function retiredSomething(ai: AiRow): boolean {
  const rec = readOldList(ai);
  return !!rec && !nothingToRetire(rec);
}

export function retireStep(): MigrationStep {
  return {
    id: "retire",
    thing: "your earlier list of allowed people",
    needs: ["old-list"],
    verify: (ctx) => aisOf(ctx.home).every((ai) => !hasKey(ai) || retired(ai, devicePublicKey(ai))),
    run: (ctx: StepContext) => {
      for (const ai of aisOf(ctx.home)) {
        if (!hasKey(ai)) continue;
        if (retired(ai, devicePublicKey(ai))) continue;
        assertNotHeld(ctx, ai);
        const key = deviceKeyOf(ai);
        const store = new Store(ai.storeFile);
        try {
          const roster = new RosterStore(store, ai.agent.actor_id, key.publicKeyB64, { key });
          roster.create(key, [], "migration-retire", { by: "migration" });
          ctx.crash(`retired-${ai.agent.device_id}`);
        } finally {
          store.close();
        }
      }
    },
  };
}

export function oldListAddedLine(added: number, label: string, d: StepDeps): string {
  const platform = d.platform ?? process.platform;
  const base = `${added === 1 ? "1 person was" : `${added} people were`} added to the old list of people allowed to reach ${label} since Baoboo last checked. The old list no longer lets anyone into its shared conversation, so they were taken off it again.`;
  if (friendsCanGetAsk(d))
    return `${base} To let one of them use ${label} again, run this on this computer:\n  baoboo allow <Baoboo ID> --level ask`;
  return isOwnUseOnly(platform) ? `${base} ${ownUseOnlySentence(platform)}` : base;
}

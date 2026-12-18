// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { versionInfo } from "../../version.js";
import { acquireLock } from "../lock.js";
import {
  newDataVersion,
  SCHEMA_PLAN,
  readDataVersion,
  unfinishedRestore,
  writeDataVersion,
  type DataVersion,
  type SchemaPlan,
} from "./data-version.js";
import { readJournal } from "./journal.js";

export type GateReason =
  "damaged" | "newer" | "migrating" | "not_migrated" | "store_newer" | "restoring" | "no_backup";

export const GATE_EXIT = 3;

const UPDATE_COMMAND = "baoboo update";

export const GATE_SENTENCES = {
  damaged:
    "Baoboo's update record on this computer is damaged. To see what is wrong, run this in a terminal:\n  baoboo migrate --check",
  newer: `This computer's Baoboo data was written by a newer Baoboo. To get the newest Baoboo, run this in a terminal:\n  ${UPDATE_COMMAND}`,
  olderProgram: `This Baoboo is older than the data it finds. The restore-data command in the newer Baoboo prepares your data for an earlier release. To get the newest Baoboo, run this in a terminal:\n  ${UPDATE_COMMAND}`,
  restoring: (version: number): string =>
    `Baoboo was returning its data on this computer to an earlier version and did not finish. To finish it, run this in a terminal:\n  baoboo restore-data ${version}`,
  migrating:
    "Baoboo is finishing an update on this computer. If it does not finish, run this in a terminal:\n  baoboo migrate",
  notMigrated:
    "Baoboo needs to update its data on this computer first. To do it now, run this in a terminal:\n  baoboo migrate",
  storeNewer: (folder: string): string =>
    `Baoboo's data for one of your AIs on this computer (folder ${folder}) was written by a newer Baoboo. To get the newest Baoboo, run this in a terminal:\n  ${UPDATE_COMMAND}`,
} as const;

export class GateRefusal extends Error {
  readonly exitCode = GATE_EXIT;
  constructor(
    readonly reason: GateReason,
    message: string,
    readonly restoreTo?: number,
  ) {
    super(message);
    this.name = "GateRefusal";
  }
}

export type GateRole =
  "normal" | "readonly" | "supervisor" | "engine" | "migrate" | "migrate-check";

export type GateResult =
  { ok: true; record: DataVersion | undefined } | { ok: false; refusal: GateRefusal };

export const newerSentence = (dv: {
  written_by: string;
  schema_ahead?: true;
  install_at_least?: string;
}): string => (dv.schema_ahead ? GATE_SENTENCES.olderProgram : GATE_SENTENCES.newer);

export const restoringSentence = (unfinished: number, plan: SchemaPlan = SCHEMA_PLAN): string =>
  GATE_SENTENCES.restoring(restoreTarget(unfinished, plan));
export const restoreTarget = (unfinished: number, plan: SchemaPlan = SCHEMA_PLAN): number =>
  unfinished || (plan.forward[0]?.from ?? 1);
export const restoringRefusal = (unfinished: number, plan: SchemaPlan = SCHEMA_PLAN): GateRefusal =>
  new GateRefusal(
    "restoring",
    restoringSentence(unfinished, plan),
    restoreTarget(unfinished, plan),
  );

export function checkStartGate(o: {
  home: string;
  role: GateRole;
  version?: string;
  plan?: SchemaPlan;
  lookOnly?: boolean;
}): GateResult {
  const version = o.version ?? versionInfo().version;
  const plan = o.plan ?? SCHEMA_PLAN;
  const dv = readDataVersion(o.home, version, plan);
  if (dv.kind === "newer") return refuse("newer", newerSentence(dv));
  const unfinished = unfinishedRestore(o.home);
  if (unfinished !== undefined) return { ok: false, refusal: restoringRefusal(unfinished, plan) };
  const journal = readJournal(o.home);
  if (journal.kind === "newer") return refuse("newer", GATE_SENTENCES.newer);
  if ((dv.kind === "damaged" || journal.kind === "damaged") && o.role !== "migrate-check")
    return refuse("damaged", GATE_SENTENCES.damaged);
  const record = dv.kind === "ok" ? dv.record : undefined;
  if (record && record.format < plan.current && (o.role === "normal" || o.role === "engine"))
    return refuse("not_migrated", GATE_SENTENCES.notMigrated);
  if (record?.state === "migrating" && o.role === "normal")
    return refuse("migrating", GATE_SENTENCES.migrating);
  if (dv.kind === "absent" && (o.role === "normal" || o.role === "engine")) {
    if (hasData(o.home)) return refuse("not_migrated", GATE_SENTENCES.notMigrated);
    if (o.role === "normal" && !o.lookOnly) {
      const fresh = stampFresh(o.home, version);
      if (!fresh) return refuse("migrating", GATE_SENTENCES.migrating);
      return { ok: true, record: fresh };
    }
  }
  return { ok: true, record };
}

export function hasData(home: string): boolean {
  if (fs.existsSync(path.join(home, "config.yaml"))) return true;
  try {
    return fs.readdirSync(path.join(home, "agents")).length > 0;
  } catch {
    return false;
  }
}

function stampFresh(home: string, version: string): DataVersion | undefined {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const release = acquireLock(path.join(home, "runner.lock"), "gate");
  if (!release) return undefined;
  try {
    const again = readDataVersion(home, version);
    if (again.kind === "ok") return again.record.state === "complete" ? again.record : undefined;
    if (again.kind !== "absent" || hasData(home)) return undefined;
    const r = newDataVersion({ from: "none", myVersion: version });
    r.state = "complete";
    writeDataVersion(home, r);
    return r;
  } finally {
    release();
  }
}

export function startGateNotice(
  home: string,
  version?: string,
): { reason: GateReason; sentence: string; fix: string } | undefined {
  const r = checkStartGate({
    home,
    role: "normal",
    lookOnly: true,
    ...(version ? { version } : {}),
  });
  if (r.ok) return undefined;
  return { reason: r.refusal.reason, sentence: r.refusal.message, fix: gateFix(r.refusal) };
}

export function gateFix(refusal: GateRefusal): string {
  const { reason, restoreTo } = refusal;
  return reason === "not_migrated" || reason === "migrating"
    ? "baoboo migrate"
    : reason === "damaged"
      ? "baoboo migrate --check"
      : reason === "restoring"
        ? `baoboo restore-data ${restoreTo ?? restoreTarget(0)}`
        : "baoboo update";
}

export const updatePassesGate = (reason: GateReason): boolean =>
  reason === "newer" || reason === "store_newer";

export function assertStartGate(o: { home: string; role: GateRole; version?: string }): void {
  const r = checkStartGate(o);
  if (!r.ok) throw r.refusal;
}

const refuse = (reason: GateReason, message: string): GateResult => ({
  ok: false,
  refusal: new GateRefusal(reason, message),
});

export function cliGateRole(cmd: string | undefined): GateRole | undefined {
  if (cmd === undefined) return undefined;
  if (
    ["doctor", "uninstall", "run", "migrate", "restore-data", "help", "--help", "-h"].includes(cmd)
  )
    return undefined;
  return cmd === "status" ? "readonly" : "normal";
}

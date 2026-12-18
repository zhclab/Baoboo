// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { compareVersions, versionInfo } from "../../../version.js";
import { readDataVersion } from "../data-version.js";
import {
  registerStep,
  registeredSteps,
  runMigration,
  type MigrationResult,
  type MigrationStep,
  type StepContext,
} from "../runner.js";
import { approverStep } from "./approver.js";
import { backupStep, listBackups, listHash, manifestHashOf, type Manifest } from "./backup.js";
import { claimsStep } from "./claims.js";
import {
  aisOf,
  assertNotHeld,
  sha256File,
  userHomeOf,
  present,
  withStoreRead,
  type StepDeps,
} from "./common.js";
import { configRowsReady, configRowsSettled, configRowsStep } from "./config-rows.js";
import { entriesStep, readsDiskListAhead, serviceSelfPaths, serviceStep } from "./entries.js";
import { fenceStep } from "./fence.js";
import { oldListStep, retireStep } from "./list.js";
import { proposalStep } from "./proposal.js";
import { foldersStep } from "./folders.js";
import { serviceFileOf } from "../../../commands/service.js";
import Database from "better-sqlite3";
import { STORE_USER_VERSION } from "../data-version.js";

export function preflightStep(): MigrationStep {
  const check = (ctx: StepContext): boolean => {
    aisOf(ctx.home);
    return true;
  };
  return {
    id: "preflight",
    thing: "your AIs' settings",
    verify: check,
    run: (ctx) => void check(ctx),
  };
}

export const SWITCH_ON_BLOCKED_BY = ["fence", "proposal"] as const;
const WAITS_ON: Record<(typeof SWITCH_ON_BLOCKED_BY)[number], string> = {
  fence: "the server's record of this computer's Baoboo version",
  proposal: "the choice of who can use your AIs",
};

export function switchOnStep(needs: readonly string[], d: StepDeps = {}): MigrationStep {
  const failedServerStep = (
    ctx: StepContext,
  ): (typeof SWITCH_ON_BLOCKED_BY)[number] | undefined => {
    const dv = readDataVersion(ctx.home, d.version ?? versionInfo().version);
    if (dv.kind !== "ok") return undefined;
    return SWITCH_ON_BLOCKED_BY.find((id) => dv.record.steps[id]?.state === "failed");
  };
  const stamped = (file: string): boolean =>
    withStoreRead(
      file,
      (db) => db.pragma("user_version", { simple: true }) === STORE_USER_VERSION,
    ) ?? true;
  return {
    id: "switch-on",
    thing: "the switch to the new version",
    needs,
    verify: (ctx) => !failedServerStep(ctx) && aisOf(ctx.home).every((ai) => stamped(ai.storeFile)),
    run: (ctx) => {
      const failed = failedServerStep(ctx);
      if (failed)
        throw new Error(
          `it waits until ${WAITS_ON[failed]} is done, and that part has not worked yet. Baoboo tries again the next time it starts; if this keeps showing, run:\n  baoboo doctor`,
        );
      for (const ai of aisOf(ctx.home)) {
        if (stamped(ai.storeFile)) continue;
        assertNotHeld(ctx, ai);
        const db = new Database(ai.storeFile, { fileMustExist: true });
        try {
          db.pragma("busy_timeout = 5000");
          const uv = db.pragma("user_version", { simple: true });
          if (typeof uv === "number" && uv > STORE_USER_VERSION)
            throw new Error(
              "one of your AIs has data from a newer Baoboo. Install the newest Baoboo the way you installed this one (in the Baoboo app: Check for Updates…), then run:\n  baoboo migrate",
            );
          db.pragma(`user_version = ${STORE_USER_VERSION}`);
        } finally {
          db.close();
        }
        ctx.crash(`stamped-${ai.agent.device_id}`);
      }
    },
  };
}

export function migrationSteps(
  d: StepDeps = {},
  extra: readonly MigrationStep[] = [],
): MigrationStep[] {
  const service = serviceStep(d);
  const rows = configRowsReady() ? configRowsStep() : undefined;
  const oldList = oldListStep(d);
  const changedSince = (ctx: StepContext, m: Manifest): boolean => {
    const svc = serviceFileOf(
      { platform: d.platform ?? process.platform, userHome: userHomeOf(ctx, d), env: ctx.env },
      ctx.env,
    );
    const differs = (file: string): boolean =>
      (sha256File(file) ?? "absent") !== (manifestHashOf(m, file) ?? "absent");
    const sync = (s: MigrationStep): boolean => {
      try {
        return s.verify(ctx) === true;
      } catch {
        return false;
      }
    };
    if (svc && differs(svc) && !sync(service)) return true;
    if (rows && differs(path.join(ctx.home, "config.yaml")) && !configRowsSettled(ctx.home))
      return true;
    for (const ai of aisOf(ctx.home)) {
      const was = m.list_hashes[ai.agent.device_id];
      if (
        was !== undefined &&
        was !== listHash(ai.storeFile) &&
        present(path.join(ai.dir, "migration-old-list.json")) &&
        !sync(oldList)
      )
        return true;
    }
    return false;
  };
  const local: MigrationStep[] = [
    preflightStep(),
    readsDiskListAhead(backupStep(d, { changedSince }), (ctx) => serviceSelfPaths(d, ctx)),
    oldList,
    retireStep(),
    approverStep(),
    entriesStep(d),
    service,
    ...(rows ? [rows] : []),
    claimsStep(),
    ...extra,
  ];
  return [
    ...local,
    fenceStep(d),
    proposalStep(d),
    switchOnStep(
      local.map((s) => s.id),
      d,
    ),
  ];
}

let registered = false;
export function registerMigrationSteps(d: StepDeps = {}): void {
  if (registered || registeredSteps().length) return;
  registered = true;
  for (const s of migrationSteps(d, [foldersStep(d)])) registerStep(s);
}

export async function migrateAddedAi(o: {
  home: string;
  env: NodeJS.ProcessEnv;
  out: (l: string) => void;
}): Promise<MigrationResult | undefined> {
  if (!registeredSteps().length) return undefined;
  try {
    return await runMigration({ home: o.home, env: o.env, out: o.out, lockHeld: true });
  } catch (e) {
    o.out(
      `Baoboo could not update its data for the new AI: ${(e as Error).message}. Baoboo tries again the next time it starts; to see where it stands, run:\n  baoboo doctor`,
    );
    return undefined;
  }
}

export const BACKUP_KEEP_MS = 30 * 24 * 3600_000;

export function cleanUpBackups(o: { home: string; now?: Date; version?: string }): string[] {
  const version = o.version ?? versionInfo().version;
  const dv = readDataVersion(o.home, version);
  if (dv.kind !== "ok" || dv.record.state !== "complete") return [];
  const now = (o.now ?? new Date()).getTime();
  const removed: string[] = [];
  for (const b of listBackups(o.home)) {
    const m = b.manifest;
    if (!m?.by) continue;
    if (now - Date.parse(m.at) < BACKUP_KEEP_MS) continue;
    if (compareVersions(version, m.by) <= 0) continue;
    fs.rmSync(b.dir, { recursive: true, force: true });
    removed.push(b.dir);
  }
  return removed;
}

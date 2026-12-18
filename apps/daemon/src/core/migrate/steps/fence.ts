// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ClientVersionSchema,
  compareClientVersions,
  MIGRATION_DEVICE_ROUTES,
  VersionFloorResponseSchema,
  versionFloorSigningInput,
} from "@baoboo/protocol";
import { ApiError, DaemonOfflineError } from "../../../api/errors.js";
import { signRoster } from "../../../session-bind/roster.js";
import type { MigrationStep, StepContext, StepOutcome } from "../runner.js";
import {
  aisOf,
  aiLabel,
  apiFor,
  assertNotHeld,
  deviceKeyOf,
  devicePublicKey,
  present,
  nowOf,
  storedList,
  versionOf,
  withStoreRead,
  type AiRow,
  type StepDeps,
} from "./common.js";
import { oldListPath, retired, retiredSomething } from "./list.js";

const FenceDataSchema = z
  .object({
    floors: z.record(z.string(), z.string()),
    uploaded: z.record(z.string(), z.number()).optional(),
  })
  .loose();
type FenceData = z.infer<typeof FenceDataSchema>;

const dataOf = (ctx: StepContext): FenceData => {
  const r = FenceDataSchema.safeParse(ctx.data());
  return r.success ? r.data : { floors: {} };
};

export function isUnavailable(e: unknown): boolean {
  if (e instanceof DaemonOfflineError) return true;
  if (e instanceof ApiError)
    return (
      (e.status === 403 && e.fromServer && e.code === "terms_required") ||
      e.status === 404 ||
      e.status === 405 ||
      e.status === 0 ||
      e.status >= 500 ||
      e.retryable
    );
  return false;
}

function routeVersion(v: string): string {
  const core = v.split(/[-+]/)[0]!;
  if (!ClientVersionSchema.safeParse(core).success)
    throw new Error(`this program's version (${v}) cannot be sent to the server`);
  return core;
}

const floorHolds = (floor: string | undefined, mine: string): boolean =>
  !!floor &&
  ClientVersionSchema.safeParse(floor).success &&
  compareClientVersions(floor, mine) >= 0;

function uploadDue(ai: AiRow, data: FenceData): { counter: number; roster: string[] } | undefined {
  if (!present(oldListPath(ai))) return undefined;
  if (!retiredSomething(ai)) return undefined;
  const pub = devicePublicKey(ai);
  if (!retired(ai, pub)) return undefined;
  const l = withStoreRead(ai.storeFile, (db) => storedList(db, ai.agent.actor_id, pub));
  if (!l || l.kind !== "ok") return undefined;
  return data.uploaded?.[ai.agent.device_id] === l.counter
    ? undefined
    : { counter: l.counter, roster: l.roster };
}

export function fenceStep(d: StepDeps): MigrationStep {
  return {
    id: "fence",
    thing: "the server's record of this computer's Baoboo version",
    mayWait: true,
    verify: (ctx) => {
      const mine = routeVersion(versionOf(d));
      const data = dataOf(ctx);
      return aisOf(ctx.home).every(
        (ai) =>
          floorHolds(data.floors[ai.agent.device_id], mine) && uploadDue(ai, data) === undefined,
      );
    },
    run: async (ctx): Promise<StepOutcome> => {
      const mine = routeVersion(versionOf(d));
      const data = dataOf(ctx);
      let waiting = false;
      const errors: string[] = [];
      for (const ai of aisOf(ctx.home)) {
        const done =
          floorHolds(data.floors[ai.agent.device_id], mine) && uploadDue(ai, data) === undefined;
        if (done) continue;
        const fail = (e: unknown): void => {
          if (isUnavailable(e)) waiting = true;
          else errors.push(`${aiLabel(ai.agent)}: ${(e as Error).message}`);
        };
        let api: ReturnType<typeof apiFor>;
        try {
          assertNotHeld(ctx, ai);
          api = apiFor(ctx.home, ai, d, ctx.env);
        } catch (e) {
          fail(e);
          continue;
        }
        try {
          const sent = await uploadRetired(ai, api, data);
          if (sent !== undefined) {
            data.uploaded = { ...data.uploaded, [ai.agent.device_id]: sent };
            ctx.saveData(data);
          }
        } catch (e) {
          fail(e);
        }
        if (floorHolds(data.floors[ai.agent.device_id], mine)) continue;
        try {
          const key = deviceKeyOf(ai);
          const signed_at = nowOf(d).toISOString();
          const body = {
            v: 1,
            device_id: ai.agent.device_id,
            version: mine,
            signed_at,
            signature: key.sign(
              versionFloorSigningInput({ device_id: ai.agent.device_id, version: mine, signed_at }),
            ),
          };
          const route = MIGRATION_DEVICE_ROUTES.version_floor_put;
          const res = await api.request(route.method, route.path, {
            body,
            schema: VersionFloorResponseSchema,
          });
          const floor = res.data.highest_client_version;
          if (res.data.device_id.toLowerCase() !== ai.agent.device_id.toLowerCase())
            throw new Error("the server answered for another device");
          if (!floorHolds(floor, mine))
            throw new Error(
              `the server still lists an older Baoboo version for this computer (${floor}) than this one (${mine})`,
            );
          data.floors[ai.agent.device_id] = floor;
          ctx.saveData(data);
          ctx.crash(`floor-${ai.agent.device_id}`);
        } catch (e) {
          fail(e);
        }
      }
      if (errors.length) throw new Error(errors.join("; "));
      return waiting ? "unavailable" : "done";
    },
  };
}

async function uploadRetired(
  ai: AiRow,
  api: ReturnType<typeof apiFor>,
  data: FenceData,
): Promise<number | undefined> {
  const due = uploadDue(ai, data);
  if (due === undefined) return undefined;
  const key = deviceKeyOf(ai);
  const s = signRoster(key, ai.agent.actor_id, due.counter, due.roster);
  await api.request("PUT", `/v1/agents/${ai.agent.actor_id}/roster`, {
    body: {
      v: 1,
      counter: s.counter,
      roster: s.roster,
      signer_public_key: s.signer_public_key,
      signature: s.signature,
    },
  });
  return due.counter;
}

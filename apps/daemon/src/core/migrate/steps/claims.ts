// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { SessionClaims, claimKey, homeRecords } from "../../session-claims.js";
import type { MigrationStep, StepContext } from "../runner.js";
import {
  aisOf,
  aiLabel,
  assertNotHeld,
  storedBinding,
  withStoreRead,
  type AiRow,
} from "./common.js";

interface Bound {
  ai: AiRow;
  key: { host: string; sessionId: string };
}

function bindings(home: string): Bound[] {
  const out: Bound[] = [];
  for (const ai of aisOf(home)) {
    const b = withStoreRead(ai.storeFile, (db) => storedBinding(db));
    if (b?.confirmed && !b.stopped)
      out.push({ ai, key: { host: b.host, sessionId: b.nativeSessionId } });
  }
  return out;
}

const DataSchema = z.object({ conflicts: z.array(z.string()) }).loose();
const dataOf = (ctx: StepContext): z.infer<typeof DataSchema> => {
  const r = DataSchema.safeParse(ctx.data());
  return r.success ? r.data : { conflicts: [] };
};

function conflictsOf(bs: Bound[]): Map<string, string> {
  const by = new Map<string, string[]>();
  for (const b of bs) {
    const k = claimKey(b.key);
    by.set(k, [...(by.get(k) ?? []), b.ai.agent.actor_id.toLowerCase()]);
  }
  const out = new Map<string, string>();
  for (const [k, ais] of by) if (ais.length > 1) out.set(k, `${k}|${[...ais].sort().join(",")}`);
  return out;
}

export function claimsStep(): MigrationStep {
  return {
    id: "claims",
    thing: "the record of which AI each shared session belongs to",
    needs: ["backup"],
    verify: (ctx) => {
      const bs = bindings(ctx.home);
      const conflicts = conflictsOf(bs);
      const data = dataOf(ctx);
      const claims = new SessionClaims(ctx.home, homeRecords(ctx.home));
      const file = claims.read();
      return bs.every((b) => {
        const k = claimKey(b.key);
        const c = conflicts.get(k);
        if (c) return data.conflicts.includes(c);
        const e = claims.holder(b.key, file);
        if (e?.state === "confirmed" && e.ai === b.ai.agent.actor_id.toLowerCase()) return true;
        return (
          !!e && data.conflicts.includes(`${k}|held:${e.ai}|${b.ai.agent.actor_id.toLowerCase()}`)
        );
      });
    },
    run: (ctx) => {
      const bs = bindings(ctx.home);
      const conflicts = conflictsOf(bs);
      const data = dataOf(ctx);
      const claims = new SessionClaims(ctx.home, homeRecords(ctx.home));
      const note = (tag: string, text: string): void => {
        if (data.conflicts.includes(tag)) return;
        ctx.review("session_conflict", text);
        data.conflicts.push(tag);
        ctx.saveData(data);
      };
      for (const b of bs) {
        const k = claimKey(b.key);
        const c = conflicts.get(k);
        if (c) {
          const names = bs
            .filter((x) => claimKey(x.key) === k)
            .map((x) => aiLabel(x.ai.agent))
            .join(" and ");
          note(
            c,
            `${names} were both set to the same shared conversation. Neither is connected to it now: share the conversation again with the AI you want.`,
          );
          continue;
        }
        assertNotHeld(ctx, b.ai);
        const r = claims.adopt(b.ai.agent.actor_id.toLowerCase(), b.key);
        if (!r.ok)
          note(
            `${k}|held:${r.other.ai}|${b.ai.agent.actor_id.toLowerCase()}`,
            `${aiLabel(b.ai.agent)} was set to a shared conversation that another of your AIs already has. Share the conversation again with the AI you want.`,
          );
        ctx.crash(`adopted-${b.ai.agent.device_id}`);
      }
    },
  };
}

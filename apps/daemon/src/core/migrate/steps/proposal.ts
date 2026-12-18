// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CONNECT_SAME_AI } from "../../reconnect.js";
import fs from "node:fs";
import path from "node:path";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import {
  ActorRefSchema,
  formatBaobooId,
  GrantNameSchema,
  HANDLE_RE,
  isWindowOrigin,
  MigrationProposalSchema,
  type MigrationPerson,
  type MigrationProposal,
} from "@baoboo/protocol";
import { ApiError } from "../../../api/errors.js";
import { grantStoreFor } from "../../../session-bind/grants-store.js";
import { Store } from "../../store.js";
import { readJsonRecord, writeJsonAtomic } from "../data-version.js";
import type { MigrationStep, StepContext, StepOutcome } from "../runner.js";
import {
  aisOf,
  aiLabel,
  apiFor,
  assertNotHeld,
  deviceKeyOf,
  friendsCanGetAsk,
  nowOf,
  present,
  sha256File,
  type AiRow,
  type StepDeps,
} from "./common.js";
import { isUnavailable } from "./fence.js";
import { isOwnUseOnly, ownUseOnlySentence } from "../../linux-limit.js";
import { ASK_FOR_FRIENDS } from "../../../tasks/admission.js";
import { readOldList, type OldList } from "./list.js";

export const PROPOSAL_FILE = "migration-proposal.json";
export const proposalPath = (ai: AiRow): string => path.join(ai.dir, PROPOSAL_FILE);

const DataSchema = z
  .object({
    ais: z.record(
      z.string(),
      z
        .object({
          generation: z.int(),
          kind: z.enum(["proposal", "review", "nothing"]),
          sha256: z.string().optional(),
        })
        .loose(),
    ),
  })
  .loose();
type Data = z.infer<typeof DataSchema>;
const dataOf = (ctx: StepContext): Data => {
  const r = DataSchema.safeParse(ctx.data());
  return r.success ? r.data : { ais: {} };
};

export const PROPOSAL_SENTENCES = {
  unreadable: (ai: string, platform: NodeJS.Platform = process.platform, canAsk = false): string =>
    canAsk
      ? `Your earlier list of people allowed to reach ${ai} could not be read safely; choose again who can use it.`
      : `Your earlier list of people allowed to reach ${ai} could not be read safely, so nobody on it can reach its shared conversation.${ownUse(platform)}`,
  noSession: (
    ai: string,
    names: string,
    platform: NodeJS.Platform = process.platform,
    canAsk = false,
  ): string =>
    canAsk
      ? `People you had allowed to reach ${ai}: ${names}. Share a conversation to choose what they can do.`
      : `People you had allowed to reach ${ai}: ${names}. They can no longer reach its shared conversation.${ownUse(platform)}`,
  noOwner: (ai: string): string =>
    `Baoboo doesn't know who owns ${ai} on this computer, so nobody can be offered access. To fix it, take it off this computer:\n  baoboo ai remove ${ai.replace(/ /g, "")}\nThen ${CONNECT_SAME_AI}`,
} as const;

const ownUse = (platform: NodeJS.Platform): string =>
  isOwnUseOnly(platform) ? ` ${ownUseOnlySentence(platform)}` : "";

function holds(ai: AiRow, data: Data): boolean {
  const rec = readOldList(ai);
  if (!rec) return false;
  const mine = data.ais[ai.agent.device_id];
  if (!mine || mine.generation !== rec.generation) return false;
  if (mine.kind !== "proposal") return true;
  const r = readJsonRecord(proposalPath(ai), MigrationProposalSchema);
  if (r.kind !== "ok") return false;
  return r.record.generation === rec.generation && sha256File(proposalPath(ai)) === mine.sha256;
}

export function offerableHost(host: string, platform: NodeJS.Platform, askOn = false): boolean {
  return askOn && platform === "darwin" && (/^claude/.test(host) || host === "codex");
}

export function proposalName(display: string, baoboo_id: string): string {
  let s = display.normalize("NFKC").trim();
  const cps = Array.from(s);
  let out = "";
  for (const c of cps) {
    if ((out + c).length > 64) break;
    out += c;
  }
  s = out.trim();
  if (GrantNameSchema.safeParse(s).success) return s;
  const id = formatBaobooId(baoboo_id);
  if (GrantNameSchema.safeParse(id).success) return id;
  throw new Error("a name cannot be shown safely");
}

type Who = { baoboo_id: string; name: string; kind: "human" | "agent" };

async function people(
  api: ReturnType<typeof apiFor>,
  ids: readonly string[],
): Promise<Map<string, Who>> {
  const out = new Map<string, Who>();
  for (const id of ids) {
    try {
      const r = await api.request("GET", `/v1/actors/${encodeURIComponent(id)}`);
      const a = ActorRefSchema.safeParse((r.data as { actor?: unknown } | undefined)?.actor);
      if (!a.success || a.data.id.toLowerCase() !== id || !HANDLE_RE.test(a.data.handle))
        throw new Error("the server's answer about a person cannot be read");
      out.set(id, {
        baoboo_id: a.data.handle,
        name: proposalName(a.data.display_name, a.data.handle),
        kind: a.data.type === "agent" ? "agent" : "human",
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) continue;
      throw e;
    }
  }
  return out;
}

async function ownerDisplay(
  ai: AiRow,
  ownerId: string,
  api: ReturnType<typeof apiFor>,
): Promise<{ name: string; baoboo_id: string }> {
  const o = ai.agent.owner;
  if (o?.actor_id.toLowerCase() === ownerId && o.baoboo_id && HANDLE_RE.test(o.baoboo_id) && o.name)
    return { baoboo_id: o.baoboo_id, name: proposalName(o.name, o.baoboo_id) };
  const r = await api.request("GET", "/v1/me");
  const w = (r.data as { owner?: { id?: unknown; handle?: unknown; display_name?: unknown } })
    .owner;
  if (
    !w ||
    typeof w.id !== "string" ||
    w.id.toLowerCase() !== ownerId ||
    typeof w.handle !== "string" ||
    !HANDLE_RE.test(w.handle) ||
    typeof w.display_name !== "string"
  )
    throw new Error("the server does not name the owner recorded on this computer");
  return { baoboo_id: w.handle, name: proposalName(w.display_name, w.handle) };
}

const listNames = (ws: Who[], more: number): string => {
  const shown = ws.slice(0, 20).map((w) => `${w.name} (${formatBaobooId(w.baoboo_id)})`);
  const rest = ws.length - shown.length + more;
  return shown.join(", ") + (rest > 0 ? ` and ${rest} more` : "");
};

export function proposalStep(d: StepDeps): MigrationStep {
  const platform = d.platform ?? process.platform;
  return {
    id: "proposal",
    thing: "the choice of who can use your AIs",
    needs: ["old-list"],
    mayWait: true,
    verify: (ctx) => {
      const data = dataOf(ctx);
      return aisOf(ctx.home).every((ai) => !hasKey(ai) || holds(ai, data));
    },
    run: async (ctx): Promise<StepOutcome> => {
      const data = dataOf(ctx);
      let waiting = false;
      const errors: string[] = [];
      for (const ai of aisOf(ctx.home)) {
        if (!hasKey(ai) || holds(ai, data)) continue;
        try {
          assertNotHeld(ctx, ai);
          const rec = readOldList(ai);
          if (!rec) throw new Error("the earlier list is not recorded yet");
          await proposeFor(ctx, d, platform, ai, rec, data);
          ctx.saveData(data);
          ctx.crash(`proposed-${ai.agent.device_id}`);
        } catch (e) {
          if (isUnavailable(e)) waiting = true;
          else errors.push(`${aiLabel(ai.agent)}: ${(e as Error).message}`);
        }
      }
      if (errors.length) throw new Error(errors.join("; "));
      return waiting ? "unavailable" : "done";
    },
  };
}

const hasKey = (ai: AiRow): boolean => present(path.join(ai.dir, "device.key"));

async function proposeFor(
  ctx: StepContext,
  d: StepDeps,
  platform: NodeJS.Platform,
  ai: AiRow,
  rec: OldList,
  data: Data,
): Promise<void> {
  const label = aiLabel(ai.agent);
  const ids = rec.entries.map((e) => e.actor_id);
  const mark = (kind: "review" | "nothing", text?: string): void => {
    if (text) ctx.review(kind === "review" ? "proposal" : "proposal_none", text);
    data.ais[ai.agent.device_id] = { generation: rec.generation, kind };
  };
  fs.rmSync(proposalPath(ai), { force: true });
  if (rec.list_state === "damaged" || rec.list_state === "rolled_back")
    return mark("review", PROPOSAL_SENTENCES.unreadable(label, platform, friendsCanGetAsk(d)));
  if (!rec.owner_id) return mark("review", PROPOSAL_SENTENCES.noOwner(label));
  const api = apiFor(ctx.home, ai, d, ctx.env);
  if (!rec.source) {
    if (!ids.length) return mark("nothing");
    const who = await people(api, ids);
    if (!who.size) return mark("nothing");
    return mark(
      "review",
      PROPOSAL_SENTENCES.noSession(
        label,
        listNames([...who.values()], 0),
        platform,
        friendsCanGetAsk(d),
      ),
    );
  }
  const owner = await ownerDisplay(ai, rec.owner_id, api);
  const who = await people(
    api,
    ids.filter((id) => id !== rec.owner_id),
  );

  const key = deviceKeyOf(ai);
  const store = new Store(ai.storeFile);
  let p: MigrationProposal;
  try {
    const view = grantStoreFor({ dir: ai.dir, agent: ai.agent, deviceKey: key, store }).read();
    const ok = view.state === "ok" && view.document && view.effective;
    const prev = ok ? view.document! : undefined;
    const keep: string[] = [];
    const kept = new Set<string>();
    if (prev && !view.effective!.stopped) {
      const raw = new Map(prev.grants.map((g) => [g.grant_id, g]));
      for (const g of view.effective!.grants)
        if (JSON.stringify(raw.get(g.grant_id)) === JSON.stringify(g)) {
          keep.push(g.grant_id);
          kept.add(g.grantee.toLowerCase());
        }
    }
    const offerable = offerableHost(rec.source.host, platform, d.askForFriends ?? ASK_FOR_FRIENDS);
    const persons: MigrationPerson[] = rec.entries
      .filter((e) => who.has(e.actor_id) && !kept.has(e.actor_id))
      .map((e) => {
        const w = who.get(e.actor_id)!;
        const tick = offerable && isWindowOrigin(e.origin);
        return {
          actor_id: e.actor_id,
          grant_id: uuidv7(),
          baoboo_id: w.baoboo_id,
          name: w.name,
          kind: w.kind,
          origin: e.origin,
          default_tick: tick,
          offerable,
          ...(tick
            ? {}
            : {
                reason: offerable ? ("added_without_window" as const) : ("not_offerable" as const),
              }),
        };
      });
    const top = Math.max(view.top?.epoch ?? 0, view.floor?.epoch ?? 0);
    p = MigrationProposalSchema.parse({
      v: 1,
      generation: rec.generation,
      ai_id: ai.agent.actor_id,
      device_id: ai.agent.device_id,
      owner_id: rec.owner_id,
      owner_display: owner,
      epoch: prev ? prev.epoch + 1 : top + 1,
      folded_rev_seq: prev
        ? Math.max(view.log_seq, prev.folded_rev_seq)
        : Math.max(view.top?.rev_seq ?? 0, view.floor?.rev_seq ?? 0),
      issued_at: nowOf(d).toISOString(),
      source: rec.source,
      people: persons,
      ...(keep.length ? { keep_grant_ids: keep } : {}),
      owner: { session_default: true, unconfined_default: false },
      retired_counter: rec.retired_counter,
    });
  } finally {
    store.close();
  }
  writeJsonAtomic(proposalPath(ai), p, {
    crashName: `proposal-${ai.agent.device_id}`,
    env: ctx.env,
  });
  data.ais[ai.agent.device_id] = {
    generation: rec.generation,
    kind: "proposal",
    sha256: sha256File(proposalPath(ai)),
  };
}

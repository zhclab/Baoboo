// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  BudgetPresetSchema,
  GrantLevelSchema,
  lowerBudget,
  lowerLevel,
  type DeliveryRestrictionState,
  type RestrictionState,
} from "@baoboo/protocol";
import { z } from "zod";
import type { Store } from "../core/store.js";
import {
  legacyLiveDeliveryAllowed,
  ownerOwnDeliveryAllowed,
  type GrantEvalInput,
  type LegacyGate,
} from "./grants-eval.js";
import { OWNER_PIN_KEY } from "../core/owner-pin.js";
import type { GrantStore } from "./grants-store.js";
import type { LevelGateSource } from "../tasks/admission.js";
import { type BindingRecord } from "./bind-store.js";
import { ownerTurnWakeAllowed } from "./owner-turn.js";
import { IdPins } from "./id-pins.js";

export type Restrictions = NonNullable<GrantEvalInput["restrictions"]>;
export type GateInput = Omit<GrantEvalInput, "host_levels" | "now">;

const RestrictionsSchema = z.strictObject({
  allowed: z.boolean().optional(),
  level: GrantLevelSchema.optional(),
  budget: BudgetPresetSchema.optional(),
  tool_network: z.boolean().optional(),
});
const actorId = z.string().min(1).max(128);
const GateRecordSchema = z.strictObject({
  sender: z.strictObject({
    id: actorId,
    type: z.enum(["human", "agent"]),
    handle: z.string().max(32).optional(),
  }),
  origin_human_id: actorId.optional(),
  conversation_id: actorId,
  conversation_type: z.enum(["dm", "group"]),
  project_dir: z.string().min(1).max(4096).optional(),
  restrictions: RestrictionsSchema.optional(),
});

const key = (wakeId: string): string => `grants.gate.${wakeId}`;
const restrictionKey = (actor: string): string => `grants.restriction.${actor.toLowerCase()}`;

export function narrowRestrictions(
  ...rs: Array<Restrictions | undefined>
): Restrictions | undefined {
  const present = rs.filter((r): r is Restrictions => r !== undefined);
  if (present.length === 0) return undefined;
  const out: Restrictions = {};
  for (const r of present) {
    if (r.allowed === false) out.allowed = false;
    if (r.level) out.level = out.level ? lowerLevel(out.level, r.level) : r.level;
    if (r.budget) out.budget = out.budget ? lowerBudget(out.budget, r.budget) : r.budget;
    if (r.tool_network === false) out.tool_network = false;
  }
  return out;
}

export function noteRestriction(store: Store, actor: string, r: Restrictions | undefined): void {
  if (r === undefined) return;
  const p = RestrictionsSchema.safeParse(r);
  const w = p.success ? narrowRestrictions(p.data) : { allowed: false as const };
  if (!w || Object.keys(w).length === 0) return;
  store.setKv(restrictionKey(actor), JSON.stringify(w));
}

export function clearRestriction(store: Store, actor: string): void {
  store.setKv(restrictionKey(actor), "");
}

export function applyRestrictionState(
  store: Store,
  actor: string,
  s: { state: "set"; restrictions: Restrictions } | { state: "none" } | undefined,
): void {
  if (!s) return;
  if (s.state === "none") clearRestriction(store, actor);
  else noteRestriction(store, actor, s.restrictions);
}

export class RestrictionIntake {
  private n = 0;
  private readonly stamps = new WeakMap<object, number>();
  private readonly last = new Map<string, number>();

  received(claim: object): void {
    if (!this.stamps.has(claim)) this.stamps.set(claim, ++this.n);
  }

  apply(
    store: Store,
    claim: {
      restriction_state?: DeliveryRestrictionState | undefined;
      origin_human_id?: string | null | undefined;
    },
    senderId: string,
  ): void {
    const rs = claim.restriction_state;
    if (!rs) return;
    const seq = this.stamps.get(claim) ?? 0;
    this.one(store, senderId, rs.sender, seq);
    const origin = claim.origin_human_id;
    if (origin && rs.origin_human && origin.toLowerCase() !== senderId.toLowerCase())
      this.one(store, origin, rs.origin_human, seq);
  }

  private one(store: Store, actor: string, s: RestrictionState, seq: number): void {
    const k = actor.toLowerCase();
    if (seq > 0 && seq > (this.last.get(k) ?? 0)) {
      this.last.set(k, seq);
      applyRestrictionState(store, actor, s);
      return;
    }
    if (s.state === "set")
      noteRestriction(
        store,
        actor,
        narrowRestrictions(latestRestriction(store, actor), s.restrictions),
      );
  }
}

export function latestRestriction(store: Store, actor: string): Restrictions | undefined {
  const raw = store.getKv(restrictionKey(actor));
  if (raw === undefined || raw === "") return undefined;
  try {
    const p = RestrictionsSchema.safeParse(JSON.parse(raw));
    return p.success ? p.data : { allowed: false };
  } catch {
    return { allowed: false };
  }
}

function latestFor(store: Store, x: GateInput): Restrictions | undefined {
  return narrowRestrictions(
    x.restrictions,
    latestRestriction(store, x.sender.id),
    x.origin_human_id ? latestRestriction(store, x.origin_human_id) : undefined,
  );
}

export function recordGate(store: Store, wakeId: string, x: GateInput): void {
  const restrictions = latestFor(store, x);
  const { restrictions: _own, ...rest } = x;
  void _own;
  store.setKv(key(wakeId), JSON.stringify({ ...rest, ...(restrictions ? { restrictions } : {}) }));
}

export function gateFor(store: Store, wakeId: string): GateInput | undefined {
  const raw = store.getKv(key(wakeId));
  if (!raw) return undefined;
  try {
    const p = GateRecordSchema.safeParse(JSON.parse(raw));
    if (!p.success) return undefined;
    const { project_dir, restrictions, origin_human_id, ...rest } = p.data;
    return {
      ...rest,
      ...(origin_human_id !== undefined ? { origin_human_id } : {}),
      project_dir,
      ...(restrictions ? { restrictions } : {}),
    };
  } catch {
    return undefined;
  }
}

export function actionAllowed(
  grants: GrantStore | undefined,
  store: Store,
  wakeId: string | undefined,
  input?: GateInput,
): LegacyGate {
  if (!grants) return { allowed: true, why: "no_grant_store" };
  const view = grants.read();
  if (view.state === "missing") return { allowed: true, why: "no_grant_store" };
  if (ownerTurnWakeAllowed(view, store, wakeId)) return { allowed: true, why: "owner_turn" };
  const stored = wakeId ? gateFor(store, wakeId) : undefined;
  const x = input ?? stored;
  if (!x) return { allowed: false, why: "no_grant" };
  const pins = new IdPins(grants.idPinsDir());
  const pair = { actorId: x.sender.id, handle: x.sender.handle };
  if (pair.handle && !pins.check(pair.actorId, pair.handle).ok)
    return { allowed: false, why: "permission_changed" };
  const restrictions = narrowRestrictions(latestFor(store, x), stored?.restrictions);
  const { restrictions: _own, ...rest } = x;
  void _own;
  const judged = { ...rest, ...(restrictions ? { restrictions } : {}) };
  const pin = store.getKv(OWNER_PIN_KEY)?.toLowerCase() || undefined;
  const g =
    ownerOwnDeliveryAllowed(grants, judged, pin) ?? legacyLiveDeliveryAllowed(grants, judged);
  if (!g.allowed) return g;
  if (!pair.handle || !pins.see([{ actorId: pair.actorId, handle: pair.handle }])[0]!.ok)
    return { allowed: false, why: "permission_changed" };
  return g;
}

export function admitUnderLock(
  grants: GrantStore | undefined,
  store: Store,
  wakeId: string,
  input: GateInput,
  then: () => void = () => undefined,
): LegacyGate {
  if (!grants) {
    then();
    return { allowed: true, why: "no_grant_store" };
  }
  return grants.withLock(() => {
    const g = actionAllowed(grants, store, wakeId, input);
    if (g.allowed) {
      recordGate(store, wakeId, input);
      then();
    }
    return g;
  });
}

export function connectLevelGates(
  stores: ReadonlyArray<GrantStore | undefined>,
  levels: Pick<LevelGateSource, "current">,
  binding: () => BindingRecord | undefined,
): void {
  const gates = (projectDir: string | undefined) => {
    const b = binding();
    if (!b) return undefined;
    const host =
      b.host === "codex" ? "codex" : b.host === "claude-desktop" ? "claude-desktop" : "claude-code";
    return levels.current({ host, workdir: projectDir ?? b.workdir });
  };
  for (const s of new Set(stores)) s?.useLevelGates(gates);
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { personRowHere } from "./grants-audience.js";
import { IdentityReportSchema, type Grant, type IdentityReport } from "@baoboo/protocol";
import type { GrantEvaluation } from "./grants-eval.js";
import type { GrantStoreView } from "./grants-store.js";
import { pinsUnreadableNotice, type IdPins, type PinCheck } from "./id-pins.js";
import { signedIdRefusal, type IdentityPair, type SignedIdRefusal } from "./signed-id.js";

export type { IdentityPair } from "./signed-id.js";

export interface IdentityWho {
  sender: IdentityPair;
  carried?: IdentityPair | undefined;
}

export interface IdentityWhere {
  conversation_id: string;
  project_dir: string;
  now: number;
}

export type IdRefusal =
  { why: Exclude<PinCheck, { ok: true }>["why"]; who: string } | SignedIdRefusal;

export function identitiesOf(w: IdentityWho): IdentityPair[] {
  const out = [{ id: w.sender.id.toLowerCase(), handle: w.sender.handle }];
  const c = w.carried;
  if (c && c.id.toLowerCase() !== out[0]!.id)
    out.push({ id: c.id.toLowerCase(), handle: c.handle });
  return out;
}

function grantsToCheck(
  r: Extract<GrantEvaluation, { ok: true }>,
  view: GrantStoreView,
  people: readonly IdentityPair[],
  where: IdentityWhere,
): string[] {
  const ids = new Set(r.grants.map((g) => g.grant_id));
  for (const p of people) {
    const row = personRowHere(view, { grantee: p.id, ...where });
    if (row?.ok) ids.add(row.grant.grant_id);
  }
  return [...ids];
}

export interface IdGateHooks {
  warn?: (msg: string, data: Record<string, unknown>) => void;
  tellOwner?: (line: string) => void;
}

export const NO_BAOBOO_ID_OWNER_LINE =
  "Baoboo couldn't verify who asked, so it didn't run the question. Email info@heybaoboo.com so the team can check.";

const WHY_LINE: Record<IdRefusal["why"], string> = {
  account_has_other_id:
    "this account came with another Baoboo ID than the one this computer saw it with first; refused",
  id_has_other_account:
    "this Baoboo ID came with another account than the one this computer saw it with first; refused",
  pins_unreadable: "the record of Baoboo IDs on this computer cannot be read; refused",
  no_baoboo_id: "a person the rule admitted came without a Baoboo ID (an older server?); refused",
  signed_id_differs:
    "the signed grant that admitted this person names another Baoboo ID than the one they came with; refused",
};

const REFUSED: GrantEvaluation = { ok: false, reason: "permission_changed", store_state: "ok" };
const NO_ID: GrantEvaluation = { ok: false, reason: "no_baoboo_id", store_state: "ok" };

export class IdGate {
  private unreadableTold = false;
  private noIdTold = false;

  constructor(
    private readonly pins: IdPins,
    private readonly hooks: IdGateHooks = {},
  ) {}

  before(w: IdentityWho): GrantEvaluation | undefined {
    for (const p of identitiesOf(w)) {
      if (!p.handle) continue;
      const c = this.pins.check(p.id, p.handle);
      if (!c.ok) return this.refuse({ why: c.why, who: p.id });
    }
    return undefined;
  }

  after(
    w: IdentityWho,
    where: IdentityWhere,
    r: GrantEvaluation,
    view: GrantStoreView | undefined,
  ): GrantEvaluation {
    if (!r.ok) return r;
    const people = identitiesOf(w);
    const bare = people.find((p) => !p.handle);
    if (bare) return this.refuse({ why: "no_baoboo_id", who: bare.id });
    const signed =
      view?.state === "ok" && view.effective
        ? signedIdRefusal(view.effective.grants, grantsToCheck(r, view, people, where), people)
        : undefined;
    if (signed) return this.refuse(signed);
    const seen = this.pins.see(people.map((p) => ({ actorId: p.id, handle: p.handle })));
    const bad = seen.findIndex((c) => !c.ok);
    if (bad >= 0) {
      const c = seen[bad] as Exclude<PinCheck, { ok: true }>;
      return this.refuse({ why: c.why, who: people[bad]!.id });
    }
    return r;
  }

  private refuse(x: IdRefusal): GrantEvaluation {
    this.hooks.warn?.(`Baoboo ID check (${x.why}): ${WHY_LINE[x.why]}`, { ...x });
    if (x.why === "pins_unreadable" && !this.unreadableTold) {
      this.unreadableTold = true;
      this.hooks.tellOwner?.(pinsUnreadableNotice(this.pins.path));
    }
    if (x.why === "no_baoboo_id") {
      if (!this.noIdTold) {
        this.noIdTold = true;
        this.hooks.tellOwner?.(NO_BAOBOO_ID_OWNER_LINE);
      }
      return NO_ID;
    }
    return REFUSED;
  }
}

const ID_REPORT_MAX_PINS = 5000;
const ID_REPORT_MAX_SIGNED = 500;

const pinnedEntry = IdentityReportSchema.shape.pinned.element;
const signedEntry = IdentityReportSchema.shape.signed.element;

export function identityReport(
  pins: Pick<IdPins, "all">,
  grants: readonly Pick<Grant, "grant_id" | "grantee_baoboo_id">[],
  warn?: (msg: string, data: Record<string, unknown>) => void,
): IdentityReport | undefined {
  const all = pins.all();
  let dropped = 0;
  const signed = grants.flatMap((g) => {
    const d = (g.grantee_baoboo_id ?? "").replace(/\D/g, "");
    if (!d) return [];
    const e = { grant_id: g.grant_id, baoboo_id: d };
    if (signedEntry.safeParse(e).success) return [e];
    dropped++;
    return [];
  });
  const pinned =
    all === "unreadable"
      ? []
      : Object.entries(all).flatMap(([actor_id, baoboo_id]) => {
          const e = { actor_id, baoboo_id };
          if (pinnedEntry.safeParse(e).success) return [e];
          dropped++;
          return [];
        });
  if (dropped > 0)
    warn?.(
      all === "unreadable"
        ? "identity report: the pin record is unreadable; signed rows the server would refuse are left out"
        : "identity report: not said, it holds entries the server would refuse",
      { dropped },
    );
  if (signed.length > ID_REPORT_MAX_SIGNED) return undefined;
  if (all === "unreadable") return { pins: "unreadable", pinned: [], signed };
  if (dropped > 0) return undefined;
  if (pinned.length > ID_REPORT_MAX_PINS) return undefined;
  return { pins: "ok", pinned, signed };
}

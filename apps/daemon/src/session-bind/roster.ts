// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import {
  formatBaobooId,
  ROSTER_VERSION,
  rosterSigningInput,
  type SignedRoster,
  SignedRosterSchema,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import type { Store } from "../core/store.js";
import { defaultAnchors, type RosterAnchor } from "./roster-anchor.js";

const K_ROSTER = "bind.roster";
const K_OWNER = "bind.owner_id";
const K_MARK = "bind.roster_hwm";
const K_SIGNED = "bind.roster_signed";

export type RosterHow =
  | "cli-allow"
  | "cli-seed"
  | "cli-remove"
  | "native-dialog"
  | "helper-dialog"
  | "desktop-dialog"
  | "setup-dialog"
  | "terminal"
  | "desktop-accept"
  | "sync-shrink"
  | "friend-removed"
  | "migration-retire";

export interface RosterAuditRow {
  id: number;
  at: string;
  how: string;
  counter: number;
  added: string[];
  removed: string[];
  total: number;
  meta: Record<string, unknown>;
}

export type RosterResult = "accepted" | "same" | "stale" | "invalid";

export interface LocalRoster {
  counter: number;
  roster: string[];
}

export type RosterState = "ok" | "missing" | "damaged" | "rolled_back";

const rosterCheckLine = (aiId?: string): string =>
  `To check current sharing, run:\n  baoboo access --agent ${aiId ? formatBaobooId(aiId) : "<Baoboo ID>"}\nIf your own messages can't get through, email info@heybaoboo.com.`;
export const rosterDamagedNotice = (aiId?: string): string =>
  `The old allowed list is damaged. ${rosterCheckLine(aiId)}`;
export const rosterRolledBackNotice = (aiId?: string): string =>
  `Baoboo couldn't verify the old allowed list. ${rosterCheckLine(aiId)}`;

function legacyShape(v: unknown): LocalRoster | undefined {
  const o = v as { counter?: unknown; roster?: unknown };
  if (
    !o ||
    typeof o !== "object" ||
    Object.keys(o).some((k) => k !== "counter" && k !== "roster") ||
    !Number.isSafeInteger(o.counter) ||
    (o.counter as number) < 1 ||
    !Array.isArray(o.roster) ||
    !o.roster.every((x) => typeof x === "string")
  )
    return undefined;
  return {
    counter: o.counter as number,
    roster: (o.roster as string[]).map((x) => x.toLowerCase()),
  };
}

export function verifyRoster(publicKeyB64: string, r: SignedRoster): boolean {
  try {
    const key = crypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKeyB64 },
      format: "jwk",
    });
    return crypto.verify(
      null,
      Buffer.from(
        rosterSigningInput({ ai_id: r.ai_id, counter: r.counter, roster: r.roster }),
        "utf8",
      ),
      key,
      Buffer.from(r.signature, "base64url"),
    );
  } catch {
    return false;
  }
}

export function signRoster(
  key: DeviceKey,
  aiId: string,
  counter: number,
  roster: string[],
): Omit<SignedRoster, "stored_at"> {
  const ids = [...new Set(roster.map((x) => x.toLowerCase()))].sort();
  return {
    v: ROSTER_VERSION,
    ai_id: aiId,
    counter,
    roster: ids,
    signer_public_key: key.publicKeyB64,
    signature: key.sign(rosterSigningInput({ ai_id: aiId, counter, roster: ids })),
  };
}

export interface RosterStoreOptions {
  anchors?: RosterAnchor[];
  key?: DeviceKey;
}

export function pinnedOwnerOf(store: Store): string | undefined {
  return store.getKv(K_OWNER)?.toLowerCase() || undefined;
}

export class RosterStore {
  private readonly anchors: RosterAnchor[];
  private readonly key: DeviceKey | undefined;
  private memo:
    | { raw: string | undefined; signed: boolean; value: LocalRoster | "none" | "damaged" }
    | undefined;

  constructor(
    private readonly store: Store,
    private readonly ai: string,
    private readonly ownPublicKey: string | undefined,
    o: RosterStoreOptions = {},
  ) {
    const id = `${ai}.${crypto
      .createHash("sha256")
      .update(ownPublicKey ?? "")
      .digest("hex")
      .slice(0, 16)}`;
    this.anchors = o.anchors ?? defaultAnchors(store.file ?? ":memory:", id);
    this.key = o.key && o.key.publicKeyB64 === ownPublicKey ? o.key : undefined;
  }

  ownerId(): string | undefined {
    return this.store.getKv(K_OWNER)?.toLowerCase() || undefined;
  }
  pinFromPairing(id: string): void {
    this.store.setKv(K_OWNER, id.toLowerCase());
  }

  serverAgrees(id: string | undefined): boolean {
    const pin = this.ownerId();
    return !pin || !id || id.toLowerCase() === pin;
  }

  private ensureAudit(): void {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS roster_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, how TEXT NOT NULL, counter INTEGER NOT NULL,
        added TEXT NOT NULL, removed TEXT NOT NULL, total INTEGER NOT NULL, meta TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TRIGGER IF NOT EXISTS roster_audit_no_update BEFORE UPDATE ON roster_audit BEGIN SELECT RAISE(ABORT, 'roster_audit is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS roster_audit_no_delete BEFORE DELETE ON roster_audit BEGIN SELECT RAISE(ABORT, 'roster_audit is append-only'); END;
    `);
  }

  history(): RosterAuditRow[] {
    this.ensureAudit();
    const rows = this.store.db.prepare("SELECT * FROM roster_audit ORDER BY id").all() as Array<
      Record<string, string | number>
    >;
    const arr = (v: unknown): string[] => {
      try {
        const j = JSON.parse(String(v)) as unknown;
        return Array.isArray(j) ? j.map(String) : [];
      } catch {
        return [];
      }
    };
    return rows.map((r) => ({
      id: Number(r.id),
      at: String(r.at),
      how: String(r.how),
      counter: Number(r.counter),
      added: arr(r.added),
      removed: arr(r.removed),
      total: Number(r.total),
      meta: ((): Record<string, unknown> => {
        try {
          const j = JSON.parse(String(r.meta)) as unknown;
          return j && typeof j === "object" ? (j as Record<string, unknown>) : {};
        } catch {
          return {};
        }
      })(),
    }));
  }

  mark(): number {
    let m = 0;
    for (const a of this.anchors) m = Math.max(m, a.read() ?? 0);
    if (this.anchors.length === 0) m = Math.max(m, Number(this.store.getKv(K_MARK) ?? 0) || 0);
    return m;
  }
  private raiseMark(counter: number): void {
    for (const a of this.anchors) a.write(counter);
    if (this.anchors.length === 0 && counter > (Number(this.store.getKv(K_MARK) ?? 0) || 0))
      this.store.setKv(K_MARK, String(counter));
  }

  private read(): LocalRoster | "none" | "damaged" {
    const raw = this.store.getKv(K_ROSTER);
    const marked = this.store.getKv(K_SIGNED) === "1";
    if (this.memo && this.memo.raw === raw && this.memo.signed === marked) return this.memo.value;
    const value = this.validate(raw, marked);
    this.memo = {
      raw: this.store.getKv(K_ROSTER),
      signed: this.store.getKv(K_SIGNED) === "1",
      value,
    };
    return value;
  }

  private validate(raw: string | undefined, marked: boolean): LocalRoster | "none" | "damaged" {
    if (raw === undefined) {
      if (!marked) this.store.setKv(K_SIGNED, "1");
      return "none";
    }
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      return "damaged";
    }
    if (v === null) {
      if (!marked) this.store.setKv(K_SIGNED, "1");
      return "none";
    }
    if (v && typeof v === "object" && "signature" in v) {
      const p = SignedRosterSchema.safeParse(v);
      if (
        !p.success ||
        !this.ownPublicKey ||
        p.data.ai_id.toLowerCase() !== this.ai.toLowerCase() ||
        p.data.signer_public_key !== this.ownPublicKey ||
        !verifyRoster(this.ownPublicKey, p.data)
      )
        return "damaged";
      if (!marked) this.store.setKv(K_SIGNED, "1");
      return { counter: p.data.counter, roster: p.data.roster.map((x) => x.toLowerCase()) };
    }
    const legacy = legacyShape(v);
    if (!legacy || marked) return "damaged";
    if (this.key) {
      try {
        const signed = signRoster(this.key, this.ai, legacy.counter, legacy.roster);
        if (SignedRosterSchema.safeParse(signed).success) {
          this.store.setKv(K_ROSTER, JSON.stringify(signed));
          this.store.setKv(K_SIGNED, "1");
        }
      } catch {
      }
    }
    return legacy;
  }

  private look(): { state: RosterState; roster?: LocalRoster; mark: number } {
    const p = this.read();
    const mark = this.mark();
    if (p === "damaged") return { state: "damaged", mark };
    if (p === "none") return { state: mark > 0 ? "rolled_back" : "missing", mark };
    if (p.counter < mark) return { state: "rolled_back", mark };
    if (p.counter > mark) this.raiseMark(p.counter);
    return { state: "ok", roster: p, mark: Math.max(mark, p.counter) };
  }

  state(): RosterState {
    return this.look().state;
  }

  current(): LocalRoster | undefined {
    return this.look().roster;
  }

  offer(raw: unknown): RosterResult {
    const p = SignedRosterSchema.safeParse(raw);
    if (!p.success || !this.ownPublicKey) return "invalid";
    const r = p.data;
    if (r.ai_id.toLowerCase() !== this.ai.toLowerCase()) return "invalid";
    if (r.signer_public_key !== this.ownPublicKey) return "invalid";
    if (!verifyRoster(this.ownPublicKey, r)) return "invalid";
    const { roster: cur, mark } = this.look();
    if (r.counter < mark) return "stale";
    if (cur && r.counter === cur.counter) return "same";
    this.store.setKv(
      K_ROSTER,
      JSON.stringify({
        v: r.v,
        ai_id: r.ai_id,
        counter: r.counter,
        roster: r.roster.map((x) => x.toLowerCase()),
        signer_public_key: r.signer_public_key,
        signature: r.signature,
      }),
    );
    this.store.setKv(K_SIGNED, "1");
    this.raiseMark(r.counter);
    return "accepted";
  }

  create(
    key: DeviceKey,
    ids: string[],
    how: RosterHow,
    meta: Record<string, unknown> = {},
  ): SignedRoster {
    const seen = this.look();
    const before = new Set(seen.roster?.roster ?? []);
    const counter = Math.max(seen.mark, seen.roster?.counter ?? 0) + 1;
    const signed = signRoster(key, this.ai, counter, ids) as SignedRoster;
    this.offer(signed);
    const after = new Set(ids.map((x) => x.toLowerCase()));
    try {
      this.ensureAudit();
      this.store.db
        .prepare(
          "INSERT INTO roster_audit (at, how, counter, added, removed, total, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          new Date().toISOString(),
          how,
          counter,
          JSON.stringify([...after].filter((x) => !before.has(x))),
          JSON.stringify([...before].filter((x) => !after.has(x))),
          after.size,
          JSON.stringify(
            seen.state === "ok" || seen.state === "missing"
              ? meta
              : { ...meta, replaced: seen.state },
          ),
        );
    } catch {
    }
    return signed;
  }

  allows(actorId: string): boolean | undefined {
    const r = this.current();
    if (!r) return undefined;
    return r.roster.includes(String(actorId).toLowerCase());
  }
}

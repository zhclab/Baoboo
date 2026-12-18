// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  applyGrantRevocations,
  AudienceRowSchema,
  canonicalGrantDocument,
  checkGrantSuccessor,
  GRANT_SIGNING_PREFIX,
  GrantDocumentSchema,
  parseSignedGrantDocument,
  resolveAudience,
  sanitizeGroupName,
  type AudienceAttestation,
  type AudienceRow,
  type GrantDocument,
} from "../src/index.js";
import { expectEvery } from "../../../apps/daemon/test/every.js";

const id = (n: number): string => `0193a5c2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const AI = id(1);
const DEV = id(2);
const OWNER = id(3);
const GROUP = id(10);
const OTHER = id(11);
const MEMBER = id(20);
const at = "2026-11-18T10:00:00.000Z";
const source = { host: "claude-code", native_session_id: "sess-1", project_dir: "/p/x" } as const;
const session = {
  rev: 1,
  level: "ask",
  host: source.host,
  native_session_id: source.native_session_id,
  project_dir: source.project_dir,
  excluded: [],
  issued_at: at,
  issued_epoch: 1,
} as const;
const groupRow: AudienceRow = {
  ...session,
  excluded: [],
  audience_id: id(30),
  kind: "group",
  conversation_id: GROUP,
  shown_name: "Friends of the project",
};
const friendsRow: AudienceRow = { ...session, excluded: [], audience_id: id(31), kind: "friends" };
const doc = (o: Partial<GrantDocument> = {}): GrantDocument => ({
  v: 2,
  ai_id: AI,
  device_id: DEV,
  owner_id: OWNER,
  epoch: 1,
  share_epoch: 1,
  folded_rev_seq: 0,
  issued_at: at,
  source,
  approvers: [
    {
      key_id: "a".repeat(32),
      alg: "ed25519",
      public_key: "A".repeat(43),
      kind: "local_file",
      added_epoch: 1,
    },
  ],
  grants: [],
  audiences: [groupRow, friendsRow],
  ...o,
});
const att = (o: Partial<AudienceAttestation> = {}): AudienceAttestation => ({
  sender_relation: "group_member",
  group_ask: { conversation_id: GROUP, sender_id: MEMBER, member_now: true },
  mentions_this_ai: true,
  default_responder: false,
  host: source.host,
  native_session_id: source.native_session_id,
  ...o,
});
const decide = (o: Partial<Parameters<typeof resolveAudience>[0]> = {}) =>
  resolveAudience({
    rows: [groupRow, friendsRow],
    sender: { id: MEMBER, type: "human" },
    conversation_id: GROUP,
    conversation_type: "group",
    project_dir: source.project_dir,
    attestation: att(),
    ...o,
  });

describe("A5.2 the record", () => {
  it("a row is fixed to Ask by the schema", () => {
    expect(AudienceRowSchema.safeParse(groupRow).success).toBe(true);
    for (const level of ["sandbox", "codrive"])
      expect(AudienceRowSchema.safeParse({ ...groupRow, level }).success).toBe(false);
  });
  it("a group row needs its conversation, a friends row may not have one", () => {
    const { conversation_id: _c, ...noConv } = groupRow as Extract<AudienceRow, { kind: "group" }>;
    void _c;
    expect(AudienceRowSchema.safeParse(noConv).success).toBe(false);
    expect(AudienceRowSchema.safeParse({ ...friendsRow, conversation_id: GROUP }).success).toBe(
      false,
    );
  });
  it("rows exist only in version 2, beside the shared session they name", () => {
    expect(GrantDocumentSchema.safeParse(doc()).success).toBe(true);
    expect(GrantDocumentSchema.safeParse(doc({ v: 1 })).success).toBe(false);
    expect(GrantDocumentSchema.safeParse(doc({ source: undefined })).success).toBe(false);
    const elsewhere = { ...groupRow, native_session_id: "sess-2" };
    expect(GrantDocumentSchema.safeParse(doc({ audiences: [elsewhere] })).success).toBe(false);
    expect(GrantDocumentSchema.safeParse(doc({ audiences: [] })).success).toBe(false);
  });
  it("one friends row, and one row per group", () => {
    const twice = { ...friendsRow, audience_id: id(32) };
    expect(GrantDocumentSchema.safeParse(doc({ audiences: [friendsRow, twice] })).success).toBe(
      false,
    );
    const again = { ...groupRow, audience_id: id(33) };
    expect(GrantDocumentSchema.safeParse(doc({ audiences: [groupRow, again] })).success).toBe(
      false,
    );
  });
  it("a version 1 document keeps its bytes and its signing prefix", () => {
    const v1 = doc({ v: 1, audiences: undefined });
    expect(canonicalGrantDocument(v1)).toContain('"v":1');
    expect(canonicalGrantDocument(v1)).not.toContain("audiences");
    expect(GRANT_SIGNING_PREFIX).toBe("baoboo-grants/v1\n");
  });
  it("a newer version than this program reads is refused by name, never read in part", () => {
    const text = canonicalGrantDocument(doc()).replace('"v":2', '"v":3');
    const sig = { key_id: "a".repeat(32), alg: "ed25519", sig: "A".repeat(86) };
    expect(parseSignedGrantDocument({ doc: text, sig })).toMatchObject({
      ok: false,
      reason: "unsupported_version",
      version: 3,
    });
  });
});

describe("A5.2 successors", () => {
  const next = (o: Partial<GrantDocument>) => doc({ epoch: 2, ...o });
  it("a new row starts at rev 1 in this epoch; an unchanged row keeps its numbers", () => {
    const fresh = { ...friendsRow, issued_epoch: 2 };
    expect(
      checkGrantSuccessor(doc({ audiences: [groupRow] }), next({ audiences: [groupRow, fresh] })),
    ).toEqual([]);
    expect(
      checkGrantSuccessor(
        doc({ audiences: [groupRow] }),
        next({ audiences: [groupRow, friendsRow] }),
      ),
    ).toContain("audience_issued_epoch");
  });
  it("the group of a row can never be changed to another group", () => {
    const moved = { ...groupRow, conversation_id: OTHER, rev: 2, issued_epoch: 2 };
    expect(checkGrantSuccessor(doc(), next({ audiences: [moved, friendsRow] }))).toContain(
      "audience_altered",
    );
  });
  it("the version never goes back", () => {
    expect(checkGrantSuccessor(doc(), next({ v: 1, audiences: undefined }))).toContain(
      "version_lowered",
    );
  });
});

describe("A5.2 the log", () => {
  const log = (entries: unknown[]) => ({
    v: 1,
    ai_id: AI,
    device_id: DEV,
    seq: entries.length,
    entries,
  });
  const entry = (seq: number, e: object) => ({ seq, at, ...e });
  it("audience_off ends one row", () => {
    const r = applyGrantRevocations(
      doc(),
      log([entry(1, { kind: "audience_off", audience_id: groupRow.audience_id })]),
    );
    expect(r.ok && r.audiences.map((a) => a.kind)).toEqual(["friends"]);
  });
  it("audience_exclude reaches every row", () => {
    const r = applyGrantRevocations(
      doc(),
      log([entry(1, { kind: "audience_exclude", actor_id: MEMBER, baoboo_id: "12345678" })]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expectEvery(r.audiences, (a) => a.excluded.some((p) => p.actor_id === MEMBER), "audience rows");
  });
  describe("audience_readmit", () => {
    const ex = (seq: number, who = MEMBER) =>
      entry(seq, { kind: "audience_exclude", actor_id: who, baoboo_id: "12345678" });
    const back = (seq: number, excl: number, who = MEMBER) =>
      entry(seq, { kind: "audience_readmit", actor_id: who, exclude_seq: excl });
    const excludedIn = (r: ReturnType<typeof applyGrantRevocations>) =>
      r.ok ? r.audiences.map((a) => a.excluded.map((p) => p.actor_id)) : "invalid";
    it("cancels its exclusion: the rows read exactly as before it", () => {
      expect(excludedIn(applyGrantRevocations(doc(), log([ex(1), back(2, 1)])))).toEqual(
        excludedIn(applyGrantRevocations(doc(), log([]))),
      );
    });
    it("never more than before: an exclusion the document already carries stays", () => {
      const signedOut = doc({
        audiences: [
          { ...groupRow, excluded: [{ actor_id: MEMBER, baoboo_id: "12345678" }] },
          friendsRow,
        ],
      });
      const r = applyGrantRevocations(signedOut, log([ex(1), back(2, 1)]));
      expect(excludedIn(r)).toEqual([[MEMBER], []]);
    });
    it("another exclusion of the same person (an earlier one, `baoboo access remove`) keeps applying", () => {
      const r = applyGrantRevocations(doc(), log([ex(1), ex(2), back(3, 2)]));
      expect(excludedIn(r)).toEqual([[MEMBER], [MEMBER]]);
    });
    const invalid: Array<[string, unknown[]]> = [
      ["names no exclusion", [back(1, 1)]],
      ["names a later entry", [back(1, 2), ex(2)]],
      ["names another person's exclusion", [ex(1, OTHER), back(2, 1)]],
      [
        "names an entry of another kind",
        [entry(1, { kind: "audience_off", audience_id: groupRow.audience_id }), back(2, 1)],
      ],
      ["names one exclusion twice", [ex(1), back(2, 1), back(3, 1)]],
    ];
    for (const [name, entries] of invalid)
      it(`a readmit that ${name} makes the log invalid (serve nobody)`, () => {
        expect(applyGrantRevocations(doc(), log(entries))).toMatchObject({ ok: false });
      });
    it("is refused beside a version 1 document", () => {
      expect(
        applyGrantRevocations(doc({ v: 1, audiences: undefined }), log([ex(1), back(2, 1)])).ok,
      ).toBe(false);
    });
  });
  describe("grant_readmit", () => {
    const G = id(40);
    const grant = {
      grant_id: G,
      rev: 1,
      grantee: MEMBER,
      grantee_baoboo_id: "12345678",
      grantee_name: "Bea",
      project_dir: source.project_dir,
      level: "sandbox" as const,
      tool_network: false,
      budget: "standard" as const,
      issued_at: at,
      issued_epoch: 1,
    };
    const withGrant = () => doc({ grants: [grant] });
    const revoke = (seq: number, gid = G) => entry(seq, { kind: "revoke", grant_id: gid });
    const back = (seq: number, rs: number, gid = G) =>
      entry(seq, { kind: "grant_readmit", grant_id: gid, revoke_seq: rs });
    const grantsIn = (r: ReturnType<typeof applyGrantRevocations>) =>
      r.ok ? r.grants.map((g) => [g.grant_id, g.level]) : "invalid";
    it("cancels its revoke: the grant reads exactly as signed", () => {
      expect(grantsIn(applyGrantRevocations(withGrant(), log([revoke(1), back(2, 1)])))).toEqual([
        [G, "sandbox"],
      ]);
    });
    it("never more than before: a lower written before the removal still applies", () => {
      const r = applyGrantRevocations(
        withGrant(),
        log([entry(1, { kind: "lower", grant_id: G, level: "ask" }), revoke(2), back(3, 2)]),
      );
      expect(grantsIn(r)).toEqual([[G, "ask"]]);
    });
    it("a stop after the removal still ends it", () => {
      const r = applyGrantRevocations(
        withGrant(),
        log([revoke(1), entry(2, { kind: "stop" }), back(3, 1)]),
      );
      expect(grantsIn(r)).toEqual([]);
    });
    it("another revoke of the same grant keeps applying", () => {
      const r = applyGrantRevocations(withGrant(), log([revoke(1), revoke(2), back(3, 2)]));
      expect(grantsIn(r)).toEqual([]);
    });
    it("a revoke cancelled with the exclusion written beside it gives back both", () => {
      const r = applyGrantRevocations(
        withGrant(),
        log([
          entry(1, { kind: "audience_exclude", actor_id: MEMBER, baoboo_id: "12345678" }),
          revoke(2),
          back(3, 2),
          entry(4, { kind: "audience_readmit", actor_id: MEMBER, exclude_seq: 1 }),
        ]),
      );
      expect(grantsIn(r)).toEqual([[G, "sandbox"]]);
      expect(r.ok).toBe(true);
      if (r.ok) expectEvery(r.audiences, (a) => a.excluded.length === 0, "audience rows");
    });
    const invalid: Array<[string, unknown[]]> = [
      ["names no revoke", [back(1, 1)]],
      ["names a later entry", [back(1, 2), revoke(2)]],
      ["names another grant's revoke", [revoke(1, id(41)), back(2, 1)]],
      [
        "names an entry of another kind",
        [entry(1, { kind: "lower", grant_id: G, level: "ask" }), back(2, 1)],
      ],
      ["names one revoke twice", [revoke(1), back(2, 1), back(3, 1)]],
    ];
    for (const [name, entries] of invalid)
      it(`a readmit that ${name} makes the log invalid (serve nobody)`, () => {
        expect(applyGrantRevocations(withGrant(), log(entries))).toMatchObject({ ok: false });
      });
  });
  it("stop ends every row", () => {
    const r = applyGrantRevocations(doc(), log([entry(1, { kind: "stop" })]));
    expect(r.ok && r.audiences).toEqual([]);
  });
  it("these entries are refused beside a version 1 document", () => {
    const v1 = doc({ v: 1, audiences: undefined });
    expect(
      applyGrantRevocations(
        v1,
        log([entry(1, { kind: "audience_off", audience_id: groupRow.audience_id })]),
      ).ok,
    ).toBe(false);
  });
});

describe("A5.4 the decision", () => {
  it("a member the server vouches for, mentioning the AI in the opened group, is admitted by that row", () => {
    expect(decide()).toMatchObject({ ok: true, row: { audience_id: groupRow.audience_id } });
  });
  const refused: Array<[string, Partial<Parameters<typeof resolveAudience>[0]>]> = [
    ["another group", { conversation_id: OTHER }],
    ["a direct chat", { conversation_type: "dm" }],
    ["no statement from the server", { attestation: att({ group_ask: undefined }) }],
    [
      "a statement about another group",
      {
        attestation: att({
          group_ask: { conversation_id: OTHER, sender_id: MEMBER, member_now: true },
        }),
      },
    ],
    [
      "a statement about another person",
      {
        attestation: att({
          group_ask: { conversation_id: GROUP, sender_id: id(21), member_now: true },
        }),
      },
    ],
    [
      "removed from the group",
      {
        attestation: att({
          group_ask: { conversation_id: GROUP, sender_id: MEMBER, member_now: false },
        }),
      },
    ],
    ["no mention", { attestation: att({ mentions_this_ai: false }) }],
    ["an AI sender", { sender: { id: MEMBER, type: "agent" } }],
    ["a relay for a member", { origin_human_id: id(21) }],
    ["another session", { attestation: att({ native_session_id: "sess-2" }) }],
    ["another host", { attestation: att({ host: "codex" }) }],
    ["another project", { project_dir: "/p/y" }],
  ];
  for (const [name, o] of refused) it(`refuses: ${name}`, () => expect(decide(o).ok).toBe(false));
  it("refuses an excluded person", () => {
    const row = { ...groupRow, excluded: [{ actor_id: MEMBER, baoboo_id: "12345678" }] };
    expect(decide({ rows: [row] })).toEqual({ ok: false, reason: "refused" });
  });
  it("the default responder is enough under a group row and under the friends row", () => {
    const a = att({ mentions_this_ai: false, default_responder: true });
    expect(decide({ attestation: a }).ok).toBe(true);
    const friend = att({
      sender_relation: "friend",
      mentions_this_ai: false,
      default_responder: true,
      group_ask: undefined,
    });
    expect(decide({ attestation: friend }).ok).toBe(true);
    const nobody = att({
      sender_relation: "friend",
      mentions_this_ai: false,
      group_ask: undefined,
    });
    expect(decide({ attestation: nobody })).toEqual({ ok: false, reason: "refused" });
    expect(decide({ attestation: { ...friend, default_responder: false } })).toEqual({
      ok: false,
      reason: "refused",
    });
  });
  it("a friend needs the friends row and, in a group, to address the AI", () => {
    const friend = att({ sender_relation: "friend", group_ask: undefined });
    expect(decide({ attestation: friend, conversation_id: OTHER })).toMatchObject({
      ok: true,
      row: { kind: "friends" },
    });
    expect(decide({ attestation: friend, conversation_type: "dm" })).toMatchObject({
      ok: true,
      row: { kind: "friends" },
    });
    expect(decide({ attestation: friend, rows: [groupRow], conversation_id: OTHER })).toEqual({
      ok: false,
      reason: "no_row",
    });
  });
  it("RARULE: a person's @all is admitted by the group row and by the friends row", () => {
    const all = att({ mentions_this_ai: false, mention_all: true });
    expect(decide({ attestation: all, rows: [groupRow] })).toMatchObject({
      ok: true,
      row: { kind: "group" },
    });
    const friend = att({
      sender_relation: "friend",
      mentions_this_ai: false,
      mention_all: true,
      group_ask: undefined,
    });
    expect(decide({ attestation: friend, rows: [friendsRow] })).toMatchObject({
      ok: true,
      row: { kind: "friends" },
    });
  });
  it("what the server says is never enough without a row", () => {
    expect(decide({ rows: [] })).toEqual({ ok: false, reason: "refused" });
  });
});

describe("A5.4a an AI that carries a person", () => {
  const BOT = id(40);
  const carried = (o: Partial<AudienceAttestation> = {}): AudienceAttestation =>
    att({
      sender_relation: "friend_agent",
      origin_relation: "group_member",
      group_ask: {
        conversation_id: GROUP,
        sender_id: BOT,
        member_now: true,
        origin_human_id: MEMBER,
        origin_member_now: true,
      },
      ...o,
    });
  const ask = (o: Partial<Parameters<typeof resolveAudience>[0]> = {}) =>
    decide({
      sender: { id: BOT, type: "agent" },
      origin_human_id: MEMBER,
      attestation: carried(),
      ...o,
    });
  it("a member of the opened group is carried by the group's row", () => {
    expect(ask()).toMatchObject({ ok: true, via: "row", row: { kind: "group" } });
  });
  it("a friend is carried by the friends row in a direct chat", () => {
    const a = carried({ origin_relation: "friend", group_ask: undefined });
    expect(ask({ conversation_type: "dm", attestation: a })).toMatchObject({
      ok: true,
      row: { kind: "friends" },
    });
  });
  it("refuses an AI that names no person, whatever the server says about the person", () => {
    const a = carried({ origin_relation: "friend", group_ask: undefined });
    expect(ask({ conversation_type: "dm", attestation: a, origin_human_id: undefined })).toEqual({
      ok: false,
      reason: "refused",
    });
  });
  it("refuses a member the server says has left", () => {
    const a = carried({
      group_ask: {
        conversation_id: GROUP,
        sender_id: BOT,
        member_now: true,
        origin_human_id: MEMBER,
        origin_member_now: false,
      },
    });
    expect(ask({ attestation: a })).toEqual({ ok: false, reason: "refused" });
  });
  it("refuses a statement about another person", () => {
    expect(ask({ origin_human_id: id(21) }).ok).toBe(false);
  });
  it("the server calling it the owner's AI is never enough", () => {
    expect(ask({ attestation: carried({ sender_relation: "owner_agent" }) }).ok).toBe(false);
    expect(
      ask({ attestation: carried({ sender_relation: "owner_agent", local_sibling: true }) }).ok,
    ).toBe(true);
  });
  it("the pinned owner counts only for an AI of this computer", () => {
    const owner = { origin_is_owner: true, origin_relation: "owner", group_ask: undefined };
    const dm = { conversation_type: "dm" as const, origin_human_id: OWNER };
    expect(ask({ ...dm, attestation: carried(owner) }).ok).toBe(false);
    expect(ask({ ...dm, attestation: carried({ ...owner, local_sibling: true }) })).toEqual({
      ok: true,
      via: "owner",
    });
  });
  it("a person row that refuses refuses the AI too", () => {
    expect(ask({ origin_person: "refused" }).ok).toBe(false);
  });
  it("an excluded person is not carried", () => {
    const row = { ...groupRow, excluded: [{ actor_id: MEMBER, baoboo_id: "12345678" }] };
    expect(ask({ rows: [row] }).ok).toBe(false);
  });
  it("in a group the AI must be mentioned by name", () => {
    expect(ask({ attestation: carried({ mentions_this_ai: false }) }).ok).toBe(false);
  });
  it("RARULE: an AI's @all carries a person under the group row and the friends row; the default AI does not", () => {
    const viaAll = carried({ mentions_this_ai: false, mention_all: true });
    expect(ask({ attestation: viaAll })).toMatchObject({ ok: true, row: { kind: "group" } });
    expect(
      ask({
        attestation: { ...viaAll, origin_relation: "friend", group_ask: undefined },
        rows: [friendsRow],
      }),
    ).toMatchObject({ ok: true, row: { kind: "friends" } });
    const viaDefault = carried({ mentions_this_ai: false, default_responder: true });
    expect(ask({ attestation: viaDefault })).toEqual({ ok: false, reason: "refused" });
    expect(
      ask({
        attestation: { ...viaDefault, origin_relation: "friend", group_ask: undefined },
        rows: [friendsRow],
      }),
    ).toEqual({ ok: false, reason: "refused" });
    const row = { ...groupRow, excluded: [{ actor_id: MEMBER, baoboo_id: "12345678" }] };
    expect(ask({ attestation: viaAll, rows: [row] }).ok).toBe(false);
    expect(ask({ attestation: viaAll, conversation_type: "dm", rows: [friendsRow] }).ok).toBe(
      false,
    );
    expect(
      ask({
        attestation: { ...viaAll, origin_relation: "friend", group_ask: undefined },
        conversation_type: "dm",
        rows: [friendsRow],
      }),
    ).toMatchObject({ ok: true, row: { kind: "friends" } });
  });
});

describe("A5.6 a group's name", () => {
  const O = String.fromCodePoint;
  it("loses control, format and direction characters", () => {
    const hostile = `a${O(0)}b${O(0x202e)}c${O(0x2066)}d${O(0x200b)}e${O(0x07)}\nf`;
    expect(sanitizeGroupName(hostile)).toBe("a b c d e f");
  });
  it("is cut to the limit, and is never empty", () => {
    expect(sanitizeGroupName("x".repeat(10_000)).length).toBeLessThanOrEqual(64);
    expect(sanitizeGroupName(`${O(0x202e)}  `)).toBe("Unnamed group");
    expect(sanitizeGroupName(undefined)).toBe("Unnamed group");
  });
  it("a very long name costs linear time, and the cut keeps whole characters", () => {
    const best = (s: string): number => {
      let m = Infinity;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        sanitizeGroupName(s);
        m = Math.min(m, performance.now() - t0);
      }
      return m;
    };
    for (const [unit, n] of [
      ["x", 20_000],
      ["\u{1F600}", 10_000],
      ["\uFB03", 20_000],
    ] as const) {
      const raw = unit.repeat(n);
      expect(best(raw), unit).toBeLessThan(30 * best(unit.repeat(n / 10)) + 20);
      const out = sanitizeGroupName(raw);
      expect(out.length).toBeGreaterThan(0);
      expect(out.length).toBeLessThanOrEqual(64);
      expect(out).not.toMatch(/[\ud800-\udfff](?![\udc00-\udfff])/u);
    }
  });
  it("a lone surrogate cannot reach the signed text", () => {
    expect(() =>
      canonicalGrantDocument(
        doc({ audiences: [{ ...groupRow, shown_name: sanitizeGroupName(`a${O(0xd800)}b`) }] }),
      ),
    ).not.toThrow();
  });
});

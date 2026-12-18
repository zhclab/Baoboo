// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GRANT_SIGNING_PREFIX,
  GrantDocumentSchema,
  GrantIndexReportSchema,
  GrantIndexRowSchema,
  GrantSchema,
  STOP_WRITE_ORDER,
  TEAM_FILES,
  TeamAnchorSchema,
  TEAM_LIMITS,
  TEAM_SIGNING_PREFIX,
  TeamDocumentSchema,
  TeamGrantSchema,
  TeamRevocationBodySchema,
  applyGrantRevocations,
  applyTeamRevocations,
  canonicalGrantDocument,
  canonicalTeamDocument,
  changedTeamFields,
  checkTeamSuccessor,
  createSupervisorOrigins,
  describeTeamChanges,
  emptyTeamRevocations,
  grantSigningBytes,
  grantStoreState,
  parseSignedGrantDocument,
  parseSignedTeamDocument,
  reconcileFriendLog,
  resolveTeamPermission,
  selectGrantSigner,
  selectTeamSigner,
  teamFriendMark,
  teamRevocationSigningBytes,
  teamStoreAnchors,
  teamSigningBytes,
  teamSetCanonical,
  TEAM_PERMISSION_MODES,
  wideningGrantFields,
  wideningTeamFields,
  type TeamDocument,
  type TeamGrant,
  type TeamRevocationEntry,
} from "../src/index.js";
import { id } from "./fixtures.js";

const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as {
    document: unknown;
    canonical: string;
    signing_hex: string;
    signature: string;
  };
const vector = read("team-v1.json");
const v1vector = read("grant-v1.json");
const doc = TeamDocumentSchema.parse(vector.document);
const row = doc.team[0]!;
const key = doc.approvers[0]!;
const sig = { key_id: key.key_id, alg: key.alg, sig: vector.signature };
const stored = (text = vector.canonical) => ({ doc: text, sig });
const v1doc = GrantDocumentSchema.parse(v1vector.document);
const v1key = v1doc.approvers[0]!;
const v1stored = (text = v1vector.canonical) => ({
  doc: text,
  sig: { key_id: v1key.key_id, alg: v1key.alg, sig: v1vector.signature },
});

const edVerify = (publicKey: string, bytes: Uint8Array, signature: string) =>
  verify(
    null,
    bytes,
    createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(publicKey, "base64url"),
      ]),
      format: "der",
      type: "spki",
    }),
    Buffer.from(signature, "base64url"),
  );

const origins = createSupervisorOrigins({ newTaskId: () => `t-${crypto.randomUUID()}` });
const localOwner = () => origins.recordLocalOwner();
const log = (entries: Array<Record<string, unknown>>, seq = entries.length) => ({
  v: 1,
  ai_id: doc.ai_id,
  device_id: doc.device_id,
  seq,
  entries: entries.map((e, i) => ({ seq: i + 1, at: "2026-11-15T13:00:00.000Z", ...e })),
});
const sender = { ai_id: row.grantee, owner_id: doc.owner_id, device_id: row.grantee_device_id };
const friendLog = (entries: Array<Record<string, unknown>>, first = 1) => ({
  v: 1,
  ai_id: doc.ai_id,
  device_id: doc.device_id,
  seq: first - 1 + entries.length,
  entries: entries.map((e, i) => ({ seq: first + i, at: "2026-11-15T13:00:00.000Z", ...e })),
});
const friendView = (over: Record<string, unknown> = {}) => ({
  store_state: "ok",
  ai_id: doc.ai_id,
  device_id: doc.device_id,
  folded_rev_seq: 0,
  log: friendLog([]),
  ...over,
});
const base = (over: Record<string, unknown> = {}) => ({
  self: { ai_id: doc.ai_id, device_id: doc.device_id },
  friend_mark: 0,
  friend: friendView(),
  document: doc,
  revocations: emptyTeamRevocations(doc),
  store_state: "ok",
  origin: localOwner().origin,
  team_id: row.team_id,
  sender,
  local: { computer_id: doc.computer_id },
  hop: 1,
  chain: [row.grantee],
  handovers_today: { team_id: row.team_id, count: 0 },
  now: "2026-11-16T00:00:00.000Z",
  host_run: "fork",
  team_set: { digest: doc.team_set.digest, complete: true },
  ...over,
});
const secondHop = (over: Record<string, unknown> = {}) => {
  const other = { ...row, grant_id: id(0x11), grantee: id(0x50), grantee_device_id: id(0x51) };
  const d = TeamDocumentSchema.parse({ ...doc, team: [row, other] });
  const root = localOwner();
  return base({
    document: d,
    origin: origins.recordTeamChild(root.task_id)!.origin,
    sender: { ai_id: other.grantee, owner_id: doc.owner_id, device_id: other.grantee_device_id },
    hop: 2,
    chain: [row.grantee, other.grantee],
    ...over,
  });
};
const withRow = (over: Partial<TeamGrant>): TeamDocument => ({
  ...doc,
  team: [{ ...row, ...over }],
});

describe("team file: signed bytes", () => {
  it("matches a fixed vector verified with node:crypto, under its own domain baoboo-team/v1", () => {
    expect(canonicalTeamDocument(doc)).toBe(vector.canonical);
    expect(vector.canonical).toContain('"extra_reads":["/Users/o/.config/tool","/Users/o/notes"]');
    const bytes = Buffer.from(teamSigningBytes(vector.canonical));
    expect(bytes.toString("hex")).toBe(vector.signing_hex);
    expect(TEAM_SIGNING_PREFIX).toBe("baoboo-team/v1\n");
    expect(bytes.subarray(0, 15).toString("latin1")).toBe(TEAM_SIGNING_PREFIX);
    expect(edVerify(key.public_key, bytes, vector.signature)).toBe(true);
    expect(edVerify(key.public_key, grantSigningBytes(vector.canonical), vector.signature)).toBe(
      false,
    );
    expect(
      edVerify(v1key.public_key, teamSigningBytes(v1vector.canonical), v1vector.signature),
    ).toBe(false);
    expect(selectTeamSigner(sig, doc.approvers)).toEqual(selectGrantSigner(sig, doc.approvers));
  });
  it("reads back; reordered, spaced, widened or unknown text is refused", () => {
    expect(parseSignedTeamDocument(stored())).toMatchObject({ ok: true, document: doc });
    expect(parseSignedTeamDocument(JSON.stringify(stored()))).toMatchObject({ ok: true });
    const spaced = JSON.stringify(JSON.parse(vector.canonical), null, 1);
    expect(parseSignedTeamDocument(stored(spaced))).toMatchObject({ reason: "not_canonical" });
    const widened = vector.canonical.replace('"max_hops":3', '"max_hops":4');
    expect(parseSignedTeamDocument(stored(widened))).toMatchObject({ reason: "invalid" });
    const unknown = vector.canonical.replace('"team":[', '"zz":1,"team":[');
    expect(parseSignedTeamDocument(stored(unknown))).toMatchObject({ reason: "invalid" });
    const v2 = vector.canonical.replace('"v":1}', '"v":2}');
    expect(parseSignedTeamDocument(stored(v2))).toMatchObject({
      reason: "unsupported_version",
      version: 2,
    });
    expect(parseSignedTeamDocument("{")).toMatchObject({ reason: "malformed" });
  });
  it("a team row has no level and no network switch; the grant schemas know no team row", () => {
    expect(TeamGrantSchema.safeParse({ ...row, level: "sandbox" }).success).toBe(false);
    expect(TeamGrantSchema.safeParse({ ...row, tool_network: false }).success).toBe(false);
    expect(GrantSchema.safeParse({ ...row }).success).toBe(false);
  });
});

describe("the team file and the grant document never affect each other", () => {
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  type Files = Record<string, unknown>;
  const GRANT_FILES = [
    "grants.json",
    "grants.next.json",
    "revocations.json",
    "revocations.next.json",
    "policy.anchor",
  ];
  const v1Anchor = { epoch: v1doc.epoch, doc_sha256: sha(v1vector.canonical), rev_seq: 0 };
  const teamAnchor = { epoch: doc.epoch, doc_sha256: sha(vector.canonical), rev_seq: 0 };
  const readV1 = (files: Files) => {
    const p = parseSignedGrantDocument(files["grants.json"]);
    if (!p.ok) return { state: "damaged", parse: p };
    const ok = edVerify(v1key.public_key, grantSigningBytes(p.canonical), p.signature.sig);
    const state = grantStoreState({
      doc: ok ? { epoch: p.document.epoch, sha256: sha(p.canonical) } : undefined,
      log_seq: 0,
      anchors: files["policy.anchor"] ? [files["policy.anchor"] as typeof v1Anchor] : [],
    });
    const effective = applyGrantRevocations(p.document, {
      v: 1,
      ai_id: p.document.ai_id,
      device_id: p.document.device_id,
      seq: 0,
      entries: [],
    });
    return { state, canonical: p.canonical, effective };
  };
  const readTeam = (files: Files) => {
    const p = parseSignedTeamDocument(files[TEAM_FILES.doc]);
    if (!p.ok) return { state: files[TEAM_FILES.doc] === undefined ? "missing" : "damaged" };
    const ok = edVerify(key.public_key, teamSigningBytes(p.canonical), p.signature.sig);
    const state = grantStoreState({
      doc: ok ? { epoch: p.document.epoch, sha256: sha(p.canonical) } : undefined,
      log_seq: 0,
      anchors: files[TEAM_FILES.anchor] ? [files[TEAM_FILES.anchor] as typeof teamAnchor] : [],
    });
    return {
      state,
      canonical: p.canonical,
      effective: applyTeamRevocations(p.document, emptyTeamRevocations(p.document)),
    };
  };
  const v1Files: Files = { "grants.json": v1stored(), "policy.anchor": v1Anchor };
  const teamFiles: Files = { [TEAM_FILES.doc]: stored(), [TEAM_FILES.anchor]: teamAnchor };
  const olderTeam = TeamDocumentSchema.parse({
    ...doc,
    epoch: 1,
    team: [{ ...row, issued_epoch: 1 }],
  });

  const teamVariants: Array<[string, Files]> = [
    ["no team file", {}],
    ["a valid team file", teamFiles],
    ["a damaged team file", { [TEAM_FILES.doc]: "{not json", [TEAM_FILES.anchor]: teamAnchor }],
    [
      "a team file with a bad signature",
      { ...teamFiles, [TEAM_FILES.doc]: { ...stored(), sig: { ...sig, sig: v1vector.signature } } },
    ],
    [
      "an older team file (rolled back)",
      {
        [TEAM_FILES.doc]: stored(canonicalTeamDocument(olderTeam)),
        [TEAM_FILES.anchor]: teamAnchor,
      },
    ],
    [
      "a team file from a future version",
      { [TEAM_FILES.doc]: stored(vector.canonical.replace('"v":1}', '"v":7}')) },
    ],
    ["the team file placed where grants.json is not", { ...teamFiles, "team.next.json": stored() }],
  ];
  it.each(teamVariants)("friend grants are identical with %s", (_n, team) => {
    expect(readV1({ ...v1Files, ...team })).toEqual(readV1(v1Files));
    expect(readV1({ ...v1Files, ...team }).state).toBe("ok");
  });
  const v1Variants: Array<[string, Files]> = [
    ["no grant document", {}],
    ["a valid grant document", v1Files],
    ["a damaged grant document", { "grants.json": "{not json", "policy.anchor": v1Anchor }],
    [
      "a grant document of a version it does not know",
      { "grants.json": v1stored(v1vector.canonical.replace('"v":1}', '"v":2}')) },
    ],
  ];
  it.each(v1Variants)("team rows are identical with %s", (_n, v1) => {
    expect(readTeam({ ...teamFiles, ...v1 })).toEqual(readTeam(teamFiles));
    expect(readTeam({ ...teamFiles, ...v1 }).state).toBe("ok");
  });
  it("the team file names are not grant file names, and each reader refuses the other's document", () => {
    for (const f of Object.values(TEAM_FILES)) expect(GRANT_FILES).not.toContain(f);
    expect(parseSignedGrantDocument(stored())).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseSignedTeamDocument(v1stored())).toMatchObject({ ok: false, reason: "invalid" });
  });
  it("the grant document format is unchanged: domain, version, bytes", () => {
    expect(GRANT_SIGNING_PREFIX).toBe("baoboo-grants/v1\n");
    expect(canonicalGrantDocument(v1doc)).toBe(v1vector.canonical);
    expect(Buffer.from(grantSigningBytes(v1vector.canonical)).toString("hex")).toBe(
      v1vector.signing_hex,
    );
    expect(GrantDocumentSchema.safeParse({ ...v1doc, team: doc.team }).success).toBe(false);
    expect(GrantDocumentSchema.safeParse({ ...v1doc, v: 3 }).success).toBe(false);
  });
  it("a team narrowing never touches the friend log, and a friend narrowing never reads the team log", () => {
    const teamLower = log([{ kind: "lower", grant_id: row.grant_id, max_hops: 1 }]);
    expect(
      applyGrantRevocations(v1doc, {
        ...teamLower,
        ai_id: v1doc.ai_id,
        device_id: v1doc.device_id,
      }),
    ).toEqual({
      ok: false,
      reason: "revocation_invalid",
    });
    expect(
      Buffer.from(teamRevocationSigningBytes(TeamRevocationBodySchema.parse(log([])))).toString(
        "latin1",
      ),
    ).toMatch(/^baoboo-team-revocations\/v1\n/);
    expect(STOP_WRITE_ORDER).toEqual([
      "record_intent_in_pending_revokes_json",
      "append_stop_to_team_revocations_json",
      "append_stop_to_revocations_json",
      "clear_intent_in_pending_revokes_json",
    ]);
  });
});

describe("team file: schema rules", () => {
  it("limits: at most 3 hops, 100 hand-overs a day", () => {
    expect(TEAM_LIMITS).toMatchObject({ max_hops: 3, handovers_per_day: 100 });
    for (const bad of [
      { max_hops: 4 },
      { max_hops: 0 },
      { handovers_per_day: 101 },
      { handovers_per_day: 0 },
    ])
      expect(TeamGrantSchema.safeParse({ ...row, ...bad }).success).toBe(false);
    expect(TeamGrantSchema.safeParse({ ...row, max_hops: 1, handovers_per_day: 1 }).success).toBe(
      true,
    );
  });
  it("origin must be local_owner and kind team", () => {
    for (const origin of ["remote", "team", "owner", undefined])
      expect(TeamGrantSchema.safeParse({ ...row, origin }).success).toBe(false);
    expect(TeamGrantSchema.safeParse({ ...row, kind: "grant" }).success).toBe(false);
  });
  it("same owner, same computer, another device: a row for anyone else cannot be written", () => {
    expect(TeamDocumentSchema.safeParse(withRow({ grantee_owner_id: id(0x99) })).success).toBe(
      false,
    );
    expect(TeamDocumentSchema.safeParse(withRow({ computer_id: id(0x98) })).success).toBe(false);
    expect(
      TeamDocumentSchema.safeParse(withRow({ grantee_device_id: doc.device_id })).success,
    ).toBe(false);
    expect(TeamDocumentSchema.safeParse(withRow({ grantee: doc.ai_id })).success).toBe(false);
    expect(TeamDocumentSchema.safeParse(withRow({ issued_epoch: 3 })).success).toBe(false);
    expect(
      TeamDocumentSchema.safeParse({ ...doc, team: [row, { ...row, grant_id: id(0x11) }] }).success,
    ).toBe(false);
    expect(
      TeamDocumentSchema.safeParse({
        ...doc,
        team: [row, { ...row, grant_id: id(0x11), team_id: id(0x21) }],
      }).success,
    ).toBe(true);
  });
  it("extra reads are sorted, unique, absolute", () => {
    for (const extra_reads of [["/b", "/a"], ["/a", "/a"], ["a/b"], ["/a/../b"]])
      expect(TeamGrantSchema.safeParse({ ...row, extra_reads }).success).toBe(false);
    expect(
      TeamGrantSchema.safeParse({
        ...row,
        extra_reads: Array.from({ length: 17 }, (_, i) => `/p${String(i).padStart(2, "0")}`),
      }).success,
    ).toBe(false);
  });
});

describe("team file: nothing from the server creates or widens a row", () => {
  it("the display index and its report refuse a team row", () => {
    const idx = {
      grant_id: row.grant_id,
      grantee_id: row.grantee,
      conversation_id: null,
      level: "ask",
      tool_network: false,
      budget: "light",
      issued_at: row.issued_at,
      expires_at: null,
      epoch: 2,
    };
    expect(GrantIndexRowSchema.safeParse(idx).success).toBe(true);
    expect(GrantIndexRowSchema.safeParse({ ...idx, kind: "team" }).success).toBe(false);
    expect(GrantIndexRowSchema.safeParse({ ...idx, team_id: row.team_id }).success).toBe(false);
    const report = {
      v: 1,
      epoch: 2,
      share_epoch: 1,
      sharing: true,
      host: "claude-code",
      host_version: "2.1.325",
      levels: {
        ask: { state: "supported" },
        sandbox: { state: "supported" },
        codrive: { state: "unsupported" },
      },
      grants: [idx],
      pending_changes: [],
    };
    expect(GrantIndexReportSchema.safeParse(report).success).toBe(true);
    expect(GrantIndexReportSchema.safeParse({ ...report, team: doc.team }).success).toBe(false);
  });
  it("the decision context has no field that adds: extras are refused, restrictions only take away", () => {
    for (const extra of [
      { team: doc.team },
      { restrictions: { max_hops: 3 } },
      { level: "sandbox" },
      { tool_network: true },
    ])
      expect(resolveTeamPermission(base(extra))).toEqual({
        ok: false,
        reason: "invalid_team_context",
      });
    expect(resolveTeamPermission(base({ restrictions: { allowed: false } }))).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(resolveTeamPermission(base({ restrictions: { allowed: true } }))).toMatchObject({
      ok: true,
    });
  });
  it("a team store that is not ok serves nobody", () => {
    for (const s of ["missing", "damaged", "rolled_back"])
      expect(resolveTeamPermission(base({ store_state: s }))).toEqual({
        ok: false,
        reason: "team_store_unavailable",
      });
  });
});

describe("a team task gets an execution profile, not a friend level", () => {
  it("fork or headless, the member's own permission mode, confined to its own folder, with the extra reads", () => {
    expect(resolveTeamPermission(base())).toEqual({
      ok: true,
      run: {
        mode: "fork",
        permission_mode: "default",
        auto_approval: false,
        confined_to: "own_folder",
        extra_reads: row.extra_reads,
      },
      max_hops: 3,
      handovers_per_day: 100,
      grant_id: row.grant_id,
      team_id: row.team_id,
    });
    expect(resolveTeamPermission(base({ host_run: "headless" }))).toMatchObject({
      ok: true,
      run: { mode: "headless" },
    });
    expect(resolveTeamPermission(base({ host_run: "none" }))).toEqual({
      ok: false,
      reason: "host_cannot_run",
    });
    const r = resolveTeamPermission(base());
    expect(JSON.stringify(r)).not.toContain("tool_network");
    expect(
      resolveTeamPermission(base({ host_levels: { sandbox: { state: "unsupported" } } })),
    ).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
  });
});

describe("team row: where it applies", () => {
  it("applies to the member, from a local origin, on this computer, at hop 1 and inside a team run", () => {
    expect(resolveTeamPermission(base())).toMatchObject({ ok: true, grant_id: row.grant_id });
    expect(resolveTeamPermission(secondHop())).toMatchObject({ ok: true, grant_id: id(0x11) });
  });
  it("never for a remote origin or a made-up one", () => {
    expect(resolveTeamPermission(base({ origin: origins.recordRemote().origin }))).toEqual({
      ok: false,
      reason: "origin_not_local",
    });
    const viaRemote = origins.recordTeamChild(origins.recordRemote().task_id)!.origin;
    expect(resolveTeamPermission(secondHop({ origin: viaRemote }))).toEqual({
      ok: false,
      reason: "origin_not_local",
    });
    for (const o of [
      { kind: "local_owner" },
      { kind: "local_owner", root: id(1) },
      "local_owner",
      null,
      undefined,
      JSON.parse(JSON.stringify(localOwner().origin)),
      structuredClone(localOwner()).origin,
    ])
      expect(resolveTeamPermission(base({ origin: o }))).toEqual({
        ok: false,
        reason: "origin_not_local",
      });
  });
  it("never for a member of another owner, another device, another computer, or a stranger AI", () => {
    const s = (o: object) => ({
      sender: { ...sender, ...o },
      chain: [(o as { ai_id?: string }).ai_id ?? row.grantee],
    });
    expect(resolveTeamPermission(base(s({ owner_id: id(0x99) })))).toEqual({
      ok: false,
      reason: "team_owner_mismatch",
    });
    expect(resolveTeamPermission(base(s({ device_id: id(0x98) })))).toEqual({
      ok: false,
      reason: "team_device_mismatch",
    });
    expect(resolveTeamPermission(base(s({ ai_id: id(0x97) })))).toEqual({
      ok: false,
      reason: "no_team_grant",
    });
    expect(resolveTeamPermission(base({ local: { computer_id: id(0x96) } }))).toEqual({
      ok: false,
      reason: "team_computer_mismatch",
    });
  });
  it("hop, daily, chain and expiry rules", () => {
    expect(
      resolveTeamPermission(base({ handovers_today: { team_id: row.team_id, count: 100 } })),
    ).toEqual({
      ok: false,
      reason: "daily_limit",
    });
    expect(
      resolveTeamPermission(base({ handovers_today: { team_id: row.team_id, count: 99 } })),
    ).toMatchObject({ ok: true });
    expect(resolveTeamPermission(secondHop({ chain: [doc.ai_id, id(0x50)] }))).toEqual({
      ok: false,
      reason: "already_on_chain",
    });
    const short = TeamDocumentSchema.parse({
      ...doc,
      team: [
        row,
        { ...row, grant_id: id(0x11), grantee: id(0x50), grantee_device_id: id(0x51), max_hops: 1 },
      ],
    });
    expect(resolveTeamPermission(secondHop({ document: short }))).toEqual({
      ok: false,
      reason: "hop_limit",
    });
    expect(
      resolveTeamPermission(
        base({ document: withRow({ expires_at: "2026-11-16T00:00:00.000Z" }) }),
      ),
    ).toEqual({
      ok: false,
      reason: "grant_expired",
    });
    expect(resolveTeamPermission(base({ now: "2026-11-14T00:00:00.000Z" }))).toEqual({
      ok: false,
      reason: "grant_not_yet_valid",
    });
    expect(resolveTeamPermission(base({ hop: 2, chain: [id(0x50), row.grantee] }))).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
    expect(resolveTeamPermission(secondHop({ hop: 1, chain: [id(0x50)] }))).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
    expect(
      resolveTeamPermission(
        secondHop({ hop: 4, chain: [id(0x60), id(0x61), row.grantee, id(0x50)] }),
      ),
    ).toEqual({ ok: false, reason: "hop_limit" });
  });
});

describe("the resolver's inputs are tied together", () => {
  it("hop equals the chain length, and the chain ends with the sender", () => {
    const bad = { ok: false, reason: "invalid_team_context" };
    expect(resolveTeamPermission(base({ chain: [] }))).toEqual(bad);
    expect(resolveTeamPermission(base({ chain: [id(0x50)] }))).toEqual(bad);
    expect(resolveTeamPermission(secondHop({ hop: 2, chain: [id(0x50)] }))).toEqual(bad);
    expect(resolveTeamPermission(secondHop({ chain: [id(0x50), row.grantee] }))).toEqual(bad);
    expect(resolveTeamPermission(secondHop({ hop: 3, chain: [row.grantee, id(0x50)] }))).toEqual(
      bad,
    );
    expect(
      resolveTeamPermission(secondHop({ hop: 3, chain: [id(0x50), row.grantee, id(0x50)] })),
    ).toEqual(bad);
  });
  it("the row is selected by (team_id, sender), and the daily count belongs to that team", () => {
    const teamB = { ...row, grant_id: id(0x12), team_id: id(0x21), max_hops: 1, extra_reads: [] };
    const two = TeamDocumentSchema.parse({ ...doc, team: [row, teamB] });
    expect(resolveTeamPermission(base({ document: two }))).toMatchObject({
      ok: true,
      grant_id: row.grant_id,
      max_hops: 3,
    });
    expect(
      resolveTeamPermission(
        base({
          document: two,
          team_id: teamB.team_id,
          handovers_today: { team_id: teamB.team_id, count: 0 },
        }),
      ),
    ).toMatchObject({ ok: true, grant_id: teamB.grant_id, max_hops: 1, run: { extra_reads: [] } });
    expect(
      resolveTeamPermission(
        base({
          document: two,
          team_id: id(0x22),
          handovers_today: { team_id: id(0x22), count: 0 },
        }),
      ),
    ).toEqual({ ok: false, reason: "no_team_grant" });
    expect(
      resolveTeamPermission(base({ handovers_today: { team_id: id(0x21), count: 0 } })),
    ).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
    expect(resolveTeamPermission(base({ handovers_today: 0 }))).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
    expect(resolveTeamPermission(base({ team_id: undefined }))).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
  });
});

describe("revoke, lower and stop reach team rows", () => {
  const entries = (e: Array<Partial<TeamRevocationEntry> & { kind: string }>) => log(e as never);
  it("the resolver uses the rows in force after the log, never the raw document", () => {
    expect(resolveTeamPermission(base({ revocations: entries([{ kind: "stop" }]) }))).toEqual({
      ok: false,
      reason: "grant_revoked",
    });
    expect(
      resolveTeamPermission(
        base({ revocations: entries([{ kind: "revoke", grant_id: row.grant_id }]) }),
      ),
    ).toEqual({
      ok: false,
      reason: "grant_revoked",
    });
    const lowered = resolveTeamPermission(
      base({
        revocations: entries([
          {
            kind: "lower",
            grant_id: row.grant_id,
            max_hops: 1,
            handovers_per_day: 5,
            extra_reads: ["/Users/o/notes"],
          },
        ]),
      }),
    );
    expect(lowered).toMatchObject({
      ok: true,
      max_hops: 1,
      handovers_per_day: 5,
      run: { extra_reads: ["/Users/o/notes"] },
    });
    expect(
      resolveTeamPermission(
        base({
          revocations: entries([{ kind: "lower", grant_id: row.grant_id, handovers_per_day: 5 }]),
          handovers_today: { team_id: row.team_id, count: 5 },
        }),
      ),
    ).toEqual({ ok: false, reason: "daily_limit" });
    expect(
      resolveTeamPermission(
        base({
          revocations: entries([
            { kind: "lower", grant_id: row.grant_id, expires_at: "2026-11-15T18:00:00.000Z" },
          ]),
        }),
      ),
    ).toEqual({ ok: false, reason: "grant_expired" });
    expect(
      resolveTeamPermission(
        secondHop({ revocations: entries([{ kind: "revoke", grant_id: row.grant_id }]) }),
      ),
    ).toMatchObject({ ok: true });
    expect(resolveTeamPermission(base({ revocations: undefined }))).toEqual({
      ok: false,
      reason: "revocation_invalid",
    });
    expect(
      resolveTeamPermission(
        base({ revocations: { ...entries([{ kind: "stop" }]), ai_id: id(0x77) } }),
      ),
    ).toEqual({
      ok: false,
      reason: "revocation_invalid",
    });
  });
  it("narrowing only: a widening entry fails the whole log", () => {
    const widen = (e: Record<string, unknown>) =>
      applyTeamRevocations(doc, entries([{ kind: "lower", grant_id: row.grant_id, ...e }]));
    expect(widen({ extra_reads: ["/Users/o/notes", "/zz"] })).toEqual({
      ok: false,
      reason: "revocation_widening",
    });
    const capped = applyTeamRevocations(
      withRow({ max_hops: 2, handovers_per_day: 10, expires_at: "2026-12-01T00:00:00.000Z" }),
      entries([{ kind: "lower", grant_id: row.grant_id, max_hops: 3 }]),
    );
    expect(capped).toEqual({ ok: false, reason: "revocation_widening" });
    expect(
      applyTeamRevocations(
        withRow({ handovers_per_day: 10 }),
        entries([{ kind: "lower", grant_id: row.grant_id, handovers_per_day: 11 }]),
      ),
    ).toEqual({ ok: false, reason: "revocation_widening" });
    expect(
      applyTeamRevocations(
        withRow({ expires_at: "2026-12-01T00:00:00.000Z" }),
        entries([
          { kind: "lower", grant_id: row.grant_id, expires_at: "2026-12-02T00:00:00.000Z" },
        ]),
      ),
    ).toEqual({ ok: false, reason: "revocation_widening" });
    expect(applyTeamRevocations(doc, entries([{ kind: "lower", grant_id: row.grant_id }]))).toEqual(
      {
        ok: false,
        reason: "revocation_invalid",
      },
    );
    expect(
      applyTeamRevocations(doc, log([{ kind: "lower", grant_id: row.grant_id, level: "ask" }])),
    ).toEqual({
      ok: false,
      reason: "revocation_invalid",
    });
  });
  it("a revoked row is never restored, a stop clears every row, folded entries are skipped", () => {
    const r = applyTeamRevocations(
      doc,
      entries([
        { kind: "revoke", grant_id: row.grant_id },
        { kind: "lower", grant_id: row.grant_id, max_hops: 1 },
      ]),
    );
    expect(r).toEqual({ ok: true, rows: [], stopped: false, seq: 2 });
    expect(applyTeamRevocations(doc, entries([{ kind: "stop" }]))).toEqual({
      ok: true,
      rows: [],
      stopped: true,
      seq: 1,
    });
    const folded = { ...doc, folded_rev_seq: 1 };
    expect(
      applyTeamRevocations(
        folded,
        entries([{ kind: "stop" }, { kind: "lower", grant_id: row.grant_id, max_hops: 2 }]),
      ),
    ).toMatchObject({
      ok: true,
      rows: [{ max_hops: 2 }],
      stopped: false,
    });
    expect(
      applyTeamRevocations({ ...doc, folded_rev_seq: 3 }, entries([{ kind: "stop" }])),
    ).toEqual({ ok: false, reason: "revocation_invalid" });
    expect(applyTeamRevocations(doc, { ...entries([{ kind: "stop" }]), seq: 2 })).toEqual({
      ok: false,
      reason: "revocation_invalid",
    });
    expect(applyTeamRevocations(doc, emptyTeamRevocations(doc))).toEqual({
      ok: true,
      rows: doc.team,
      stopped: false,
      seq: 0,
    });
  });
});

describe("team row: changes and successors", () => {
  const next = (over: Partial<TeamGrant>, epoch = 3): TeamDocument => ({
    ...doc,
    epoch,
    team: [{ ...row, rev: 2, issued_epoch: epoch, ...over }],
  });
  it("widening: higher limits, new read paths, later or removed expiry, earlier issued_at, another member", () => {
    const w = (o: Partial<TeamGrant>) => wideningTeamFields(row, { ...row, ...o });
    expect(w({ max_hops: 2 })).toEqual([]);
    expect(wideningTeamFields({ ...row, max_hops: 2 }, row)).toEqual(["max_hops"]);
    expect(wideningTeamFields({ ...row, handovers_per_day: 10 }, row)).toEqual([
      "handovers_per_day",
    ]);
    expect(w({ extra_reads: ["/Users/o/notes"] })).toEqual([]);
    expect(w({ extra_reads: [...row.extra_reads, "/zz"] })).toEqual(["extra_reads"]);
    expect(w({ expires_at: "2027-01-01T00:00:00.000Z" })).toEqual([]);
    expect(wideningTeamFields({ ...row, expires_at: "2027-01-01T00:00:00.000Z" }, row)).toEqual([
      "expires_at",
    ]);
    expect(w({ grantee: id(0x77) })).toEqual(["grantee"]);
    expect(changedTeamFields(row, row)).toEqual([]);
    expect(w({ issued_at: "2026-11-01T00:00:00.000Z" })).toEqual(["issued_at"]);
    expect(w({ issued_at: "2026-11-20T00:00:00.000Z" })).toEqual([]);
  });
  it("swept: the grant document's widening rule counts an earlier issued_at too", () => {
    const g = v1doc.grants[0]!;
    expect(wideningGrantFields(g, { ...g, issued_at: "2026-01-01T00:00:00.000Z" })).toEqual([
      "issued_at",
    ]);
    expect(wideningGrantFields(g, { ...g, issued_at: "2027-01-01T00:00:00.000Z" })).toEqual([]);
  });
  it("describe lists added, removed and changed rows", () => {
    expect(describeTeamChanges(undefined, doc)).toEqual([{ kind: "team_added", row }]);
    expect(describeTeamChanges(doc, { ...doc, team: [] })).toEqual([{ kind: "team_removed", row }]);
    expect(describeTeamChanges(doc, next({ max_hops: 1 }))).toMatchObject([
      { kind: "team_changed", fields: ["max_hops"], widening: [] },
    ]);
  });
  it("successor rules, on the team file's own epoch", () => {
    const prev = { ...doc, epoch: 2 };
    expect(checkTeamSuccessor(prev, next({ max_hops: 1 }))).toEqual([]);
    expect(checkTeamSuccessor(prev, next({ max_hops: 1 }, 4))).toContain("epoch_not_next");
    expect(
      checkTeamSuccessor(prev, {
        ...next({ max_hops: 1 }),
        team: [{ ...row, max_hops: 1, rev: 1, issued_epoch: 3 }],
      }),
    ).toContain("team_rev");
    expect(checkTeamSuccessor(prev, next({ max_hops: 1, issued_epoch: 2 }))).toContain(
      "team_issued_epoch",
    );
    expect(checkTeamSuccessor(prev, next({ grantee: id(0x77) }))).toContain("team_member_changed");
    expect(
      checkTeamSuccessor(prev, {
        ...next({}),
        computer_id: id(0x55),
        team: [{ ...next({}).team[0]!, computer_id: id(0x55) }],
      }),
    ).toContain("identity_changed");
    expect(checkTeamSuccessor(prev, { ...next({ max_hops: 1 }), folded_rev_seq: 0 })).toEqual([]);
    expect(
      checkTeamSuccessor(
        { ...prev, folded_rev_seq: 2 },
        { ...next({ max_hops: 1 }), folded_rev_seq: 1 },
      ),
    ).toContain("folded_rev_seq_lower");
    expect(
      checkTeamSuccessor(prev, {
        ...next({ max_hops: 1 }),
        approvers: [{ ...key, public_key: "A".repeat(43) }],
      }),
    ).toContain("approver_altered");
    expect(
      checkTeamSuccessor(undefined, { ...doc, epoch: 1, team: [{ ...row, issued_epoch: 1 }] }),
    ).toEqual([]);
    expect(checkTeamSuccessor(undefined, doc)).toContain("first_epoch_not_1");
  });
});

describe("a stop that reaches only the friend log stops the team", () => {
  const stop = { kind: "stop" };
  const revoke = { kind: "revoke", grant_id: id(0x99) };
  it("older copy: the friend log carries a stop above the mark, the team log does not", () => {
    const friend = friendView({ log: friendLog([revoke, stop]) });
    expect(resolveTeamPermission(base({ friend }))).toEqual({ ok: false, reason: "team_stopped" });
    const r = reconcileFriendLog({ self: base().self, friend, friend_mark: 0 });
    expect(r).toEqual({ ok: true, append_stop: true, new_mark: 2 });
    const after = base({ friend, friend_mark: 2, revocations: log([stop]) });
    expect(resolveTeamPermission(after)).toEqual({ ok: false, reason: "grant_revoked" });
    expect(resolveTeamPermission({ ...after, friend_mark: 0 })).toEqual({
      ok: false,
      reason: "team_stopped",
    });
  });
  it("a stop at or below the mark was already reconciled; friend revokes and lowers never touch the team", () => {
    const friend = friendView({ log: friendLog([stop, revoke]) });
    expect(resolveTeamPermission(base({ friend, friend_mark: 1 }))).toMatchObject({ ok: true });
    expect(
      resolveTeamPermission(base({ friend: friendView({ log: friendLog([revoke]) }) })),
    ).toMatchObject({
      ok: true,
    });
    expect(reconcileFriendLog({ self: base().self, friend, friend_mark: 1 })).toEqual({
      ok: true,
      append_stop: false,
      new_mark: 2,
    });
  });
  it("re-signed friends: the friend document folded entries above the mark, so the team asks for the owner's check", () => {
    const folded = friendView({ folded_rev_seq: 1, log: friendLog([revoke], 2) });
    expect(resolveTeamPermission(base({ friend: folded }))).toEqual({
      ok: false,
      reason: "team_needs_check",
    });
    const stillThere = friendView({ folded_rev_seq: 1, log: friendLog([stop, revoke]) });
    expect(resolveTeamPermission(base({ friend: stillThere }))).toEqual({
      ok: false,
      reason: "team_needs_check",
    });
    const gap = friendView({ log: friendLog([revoke], 3) });
    expect(resolveTeamPermission(base({ friend: gap }))).toEqual({
      ok: false,
      reason: "team_needs_check",
    });
    expect(
      resolveTeamPermission(
        base({ friend: friendView({ log: friendLog([revoke]) }), friend_mark: 2 }),
      ),
    ).toEqual({ ok: false, reason: "team_needs_check" });
    expect(resolveTeamPermission(base({ friend: folded, friend_mark: 2 }))).toMatchObject({
      ok: true,
    });
  });
  it("a friend store that is not ok, missing, malformed or another AI's means the team refuses", () => {
    for (const store_state of ["missing", "damaged", "rolled_back"])
      expect(resolveTeamPermission(base({ friend: friendView({ store_state }) }))).toEqual({
        ok: false,
        reason: "friend_store_unavailable",
      });
    for (const friend of [
      undefined,
      null,
      {},
      friendView({ ai_id: id(0x70) }),
      friendView({ log: { ...friendLog([]), device_id: id(0x71) } }),
      friendView({ log: { ...friendLog([stop]), seq: 5 } }),
    ])
      expect(resolveTeamPermission(base({ friend }))).toEqual({
        ok: false,
        reason: "friend_store_unavailable",
      });
    expect(resolveTeamPermission(base({ friend_mark: undefined }))).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
  });
  it("the team anchor carries the mark; the lowest readable anchor counts", () => {
    const a = { epoch: 2, doc_sha256: "a".repeat(64), rev_seq: 0, friend_mark: 4 };
    expect(TeamAnchorSchema.parse(a)).toEqual(a);
    expect(TeamAnchorSchema.safeParse({ ...a, friend_mark: undefined }).success).toBe(false);
    expect(teamFriendMark([a, { ...a, friend_mark: 2 }])).toBe(2);
    expect(teamFriendMark([])).toBeUndefined();
    expect(teamStoreAnchors([a])).toEqual([{ epoch: 2, doc_sha256: "a".repeat(64), rev_seq: 0 }]);
  });
});

describe("the document must be the receiving AI's own", () => {
  it("another member's team file is refused, even though the owner signed it", () => {
    const other = TeamDocumentSchema.parse({
      ...doc,
      ai_id: id(0x70),
      device_id: id(0x71),
      team_set: {
        ...doc.team_set,
        members: [...doc.team_set.members, { ai_id: id(0x70), device_id: id(0x71) }],
      },
    });
    const ctx = base({ document: other, revocations: emptyTeamRevocations(other) });
    expect(resolveTeamPermission(ctx)).toEqual({ ok: false, reason: "not_own_document" });
    expect(
      resolveTeamPermission(base({ self: { ai_id: doc.ai_id, device_id: id(0x71) } })),
    ).toEqual({
      ok: false,
      reason: "not_own_document",
    });
    expect(resolveTeamPermission(base({ self: undefined }))).toEqual({
      ok: false,
      reason: "invalid_team_context",
    });
  });
});

describe("review: one window is one decision; the run's mode is signed", () => {
  it("a set that is not completely committed, or another set's digest, is refused", () => {
    expect(resolveTeamPermission(base())).toMatchObject({
      ok: true,
      run: { permission_mode: "default" },
    });
    expect(
      resolveTeamPermission(base({ team_set: { digest: doc.team_set.digest, complete: false } })),
    ).toEqual({
      ok: false,
      reason: "team_set_incomplete",
    });
    expect(
      resolveTeamPermission(base({ team_set: { digest: "0".repeat(64), complete: true } })),
    ).toEqual({
      ok: false,
      reason: "team_set_incomplete",
    });
    const { team_set: _omit, ...noSet } = base();
    void _omit;
    expect(resolveTeamPermission(noSet).ok).toBe(false);
  });
  it("a document must carry its set, listing itself; the row must carry a mode, never bypass", () => {
    const { team_set: _t, ...noSetDoc } = doc;
    void _t;
    expect(TeamDocumentSchema.safeParse(noSetDoc).success).toBe(false);
    expect(
      TeamDocumentSchema.safeParse({
        ...doc,
        team_set: { ...doc.team_set, members: doc.team_set.members.slice(1) },
      }).success,
    ).toBe(false);
    const { permission_mode: _p, ...noMode } = row;
    void _p;
    expect(TeamGrantSchema.safeParse(noMode).success).toBe(false);
    expect(
      TeamGrantSchema.safeParse({ ...row, permission_mode: "bypassPermissions" }).success,
    ).toBe(false);
    expect(TEAM_PERMISSION_MODES).toEqual(["plan", "default", "acceptEdits"]);
  });
  it("a higher mode is a widening (the window), a lower one only a change", () => {
    expect(
      wideningTeamFields(
        { ...row, permission_mode: "default" },
        { ...row, permission_mode: "acceptEdits" },
      ),
    ).toEqual(["permission_mode"]);
    expect(
      wideningTeamFields(
        { ...row, permission_mode: "default" },
        { ...row, permission_mode: "plan" },
      ),
    ).toEqual([]);
  });
  it("the set text covers every member's rows, in a fixed order, and not the set field itself", () => {
    const a = { ai_id: doc.ai_id, device_id: doc.device_id, team: doc.team };
    const b = { ai_id: row.grantee, device_id: row.grantee_device_id, team: [] };
    expect(teamSetCanonical([a, b])).toBe(teamSetCanonical([b, a]));
    expect(teamSetCanonical([a, b])).not.toBe(
      teamSetCanonical([{ ...a, team: [{ ...row, max_hops: 2 }] }, b]),
    );
    expect(teamSetCanonical([a, b])).not.toContain("team_set");
  });
});

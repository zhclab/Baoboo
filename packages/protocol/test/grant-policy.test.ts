// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GrantDocumentSchema, type Grant } from "../src/session/grant.js";
import {
  resolveEffectiveGrant,
  resolveChatOnlyPermission,
  migrationGrantProposal,
} from "../src/session/grant-policy.js";

const doc = GrantDocumentSchema.parse(
  JSON.parse(readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8")).document,
);
const g = doc.grants[0]!;
const human = doc.owner_id;
const conversation = g.conversation_id!;
const levels = {
  ask: { state: "supported" },
  sandbox: { state: "supported" },
  codrive: { state: "supported" },
} as const;
const base = {
  document: doc,
  store_state: "ok",
  sharing: true,
  sender: { id: g.grantee, type: "human" },
  conversation_id: conversation,
  conversation_type: "dm",
  project_dir: g.project_dir,
  now: "2026-11-14T12:00:00.000Z",
  host_levels: levels,
} as const;
const withGrants = (...grants: Grant[]) => ({ ...base, document: { ...doc, grants } });

describe("local authority and scope", () => {
  it("uses a scoped grant before the all-conversation grant", () => {
    const scoped = { ...g, level: "ask" as const };
    const wide = { ...g, grant_id: human, conversation_id: undefined, level: "codrive" as const };
    expect(resolveEffectiveGrant(withGrants(scoped, wide))).toMatchObject({
      ok: true,
      level: "ask",
    });
    expect(
      resolveEffectiveGrant({ ...withGrants(scoped, wide), conversation_id: doc.device_id }),
    ).toMatchObject({ ok: true, level: "codrive" });
    expect(
      resolveEffectiveGrant({ ...withGrants(scoped), conversation_id: doc.device_id }),
    ).toMatchObject({ ok: false, reason: "no_grant" });
    expect(
      resolveEffectiveGrant(
        withGrants({ ...scoped, expires_at: "2026-11-14T12:00:00.000Z" }, wide),
      ),
    ).toMatchObject({ ok: false, reason: "grant_expired" });
  });
  it("caps broad group co-drive at sandbox; a conversation grant is required for group co-drive", () => {
    const wide = { ...g, conversation_id: undefined, level: "codrive" as const };
    expect(
      resolveEffectiveGrant({ ...withGrants(wide), conversation_type: "group" }),
    ).toMatchObject({ ok: true, level: "sandbox" });
    expect(
      resolveEffectiveGrant({
        ...withGrants({ ...wide, conversation_id: conversation }),
        conversation_type: "group",
      }),
    ).toMatchObject({ ok: true, level: "codrive" });
  });
  it("the owner's own remote messages have no exemption", () => {
    expect(resolveEffectiveGrant({ ...base, sender: { id: human, type: "human" } })).toMatchObject({
      ok: false,
      reason: "no_grant",
    });
    expect(
      resolveEffectiveGrant({
        ...withGrants({ ...g, grantee: human, level: "ask" }),
        sender: { id: human, type: "human" },
      }),
    ).toMatchObject({ ok: true, level: "ask" });
  });
  it.each(["missing", "damaged", "rolled_back"])("serves nobody from a %s store", (state) => {
    expect(resolveEffectiveGrant({ ...base, store_state: state })).toMatchObject({
      ok: false,
      reason: "grant_store_unavailable",
    });
  });
  it("refuses stopped sharing, another project, future issuance and unknown local host capabilities", () => {
    expect(resolveEffectiveGrant({ ...base, sharing: false })).toMatchObject({
      ok: false,
      reason: "sharing_stopped",
    });
    expect(resolveEffectiveGrant({ ...base, project_dir: "/another/project" })).toMatchObject({
      ok: false,
      reason: "scope_mismatch",
    });
    expect(resolveEffectiveGrant({ ...base, now: "2026-11-12T12:00:00.000Z" })).toMatchObject({
      ok: false,
      reason: "grant_not_yet_valid",
    });
    expect(
      resolveEffectiveGrant({
        ...base,
        host_levels: { ...levels, sandbox: { state: "new_support_kind" } },
      }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
  });
  it("never falls back from an unsupported selected level, even to live", () => {
    expect(
      resolveEffectiveGrant({
        ...base,
        host_levels: { ...levels, sandbox: { state: "unverified" } },
      }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
  });
  it("cannot co-drive an AI without a source thread", () => {
    expect(
      resolveEffectiveGrant({
        ...withGrants({ ...g, level: "codrive" }),
        document: { ...doc, source: undefined, grants: [{ ...g, level: "codrive" }] },
      }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
  });
  it("server restrictions can only narrow the local result", () => {
    const local = withGrants({ ...g, level: "ask", budget: "light" });
    expect(
      resolveEffectiveGrant({
        ...local,
        restrictions: { allowed: true, level: "codrive", budget: "heavy", tool_network: true },
      }),
    ).toMatchObject({ ok: true, level: "ask", budget: "light", tool_network: false });
    expect(resolveEffectiveGrant({ ...base, restrictions: { allowed: false } })).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      resolveEffectiveGrant({ ...base, restrictions: { level: "ask", budget: "light" } }),
    ).toMatchObject({ ok: true, level: "ask", budget: "light" });
    for (const forged of [
      { binding: { mode: "collaborate" } },
      { roster: [human] },
      { exec_policy: "allow" },
      { owner_exempt: true },
    ]) {
      expect(resolveEffectiveGrant({ ...local, ...forged })).toMatchObject({
        ok: false,
        reason: "invalid_grant_context",
      });
    }
  });
  it("intersects sender, origin human, conversation, network and budget for relays", () => {
    const aiGrant = { ...g, level: "codrive" as const, budget: "heavy" as const };
    const hGrant = {
      ...g,
      grant_id: human,
      grantee: human,
      level: "ask" as const,
      budget: "light" as const,
    };
    const relay = {
      ...withGrants(aiGrant, hGrant),
      sender: { id: g.grantee, type: "agent" },
      origin_human_id: human,
      conversation_type: "group",
    };
    expect(resolveEffectiveGrant(relay)).toMatchObject({
      ok: true,
      level: "ask",
      budget: "light",
      tool_network: false,
      charged_actors: [g.grantee, human],
      grant_ids: [g.grant_id, human],
    });
    expect(
      resolveEffectiveGrant({
        ...relay,
        document: { ...doc, grants: [aiGrant, { ...hGrant, level: "codrive", budget: "heavy" }] },
      }),
    ).toMatchObject({ ok: true, level: "sandbox" });
    expect(resolveEffectiveGrant({ ...relay, origin_human_id: undefined })).toMatchObject({
      ok: false,
      reason: "origin_human_required",
    });
    expect(
      resolveEffectiveGrant({ ...relay, document: { ...doc, grants: [aiGrant] } }),
    ).toMatchObject({ ok: false, reason: "no_grant" });
    expect(
      resolveEffectiveGrant({
        ...relay,
        document: { ...doc, grants: [aiGrant, { ...hGrant, conversation_id: doc.device_id }] },
      }),
    ).toMatchObject({ ok: false, reason: "no_grant" });
  });
  it("network must be enabled in every applicable sandbox grant", () => {
    const relay = {
      ...withGrants({ ...g, tool_network: true }, { ...g, grant_id: human, grantee: human }),
      sender: { id: g.grantee, type: "agent" },
      origin_human_id: human,
    };
    expect(resolveEffectiveGrant(relay)).toMatchObject({ ok: true, tool_network: false });
    expect(
      resolveEffectiveGrant({
        ...relay,
        document: {
          ...relay.document,
          grants: relay.document.grants.map((x) => ({ ...x, tool_network: true })),
        },
      }),
    ).toMatchObject({ ok: true, tool_network: true });
  });
  it("no-project chat-only access is fixed at ask / standard and still needs social approval", () => {
    const chat = {
      has_source: false,
      has_project_dir: false,
      sender: { id: g.grantee, type: "human" },
      sender_friend_approved: true,
    } as const;
    expect(resolveChatOnlyPermission({ ...chat, sender_friend_approved: false })).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(resolveChatOnlyPermission(chat)).toEqual({
      ok: true,
      level: "ask",
      budget: "standard",
      tool_network: false,
      grant_ids: [],
      charged_actors: [g.grantee],
    });
    expect(resolveChatOnlyPermission({ ...chat, restrictions: { budget: "heavy" } })).toMatchObject(
      { ok: true, budget: "standard" },
    );
    expect(resolveChatOnlyPermission({ ...chat, restrictions: { budget: "light" } })).toMatchObject(
      { ok: true, budget: "light" },
    );
    for (const extra of [{ has_source: true }, { has_project_dir: true }, { level: "sandbox" }])
      expect(resolveChatOnlyPermission({ ...chat, ...extra })).toMatchObject({
        ok: false,
        reason: "invalid_grant_context",
      });
    const relay = { ...chat, sender: { id: doc.ai_id, type: "agent" } } as const;
    expect(resolveChatOnlyPermission(relay)).toMatchObject({
      ok: false,
      reason: "origin_human_required",
    });
    expect(resolveChatOnlyPermission({ ...relay, origin_human_id: human })).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      resolveChatOnlyPermission({ ...relay, origin_human_id: human, origin_friend_approved: true }),
    ).toMatchObject({ ok: true, level: "ask", charged_actors: [doc.ai_id, human] });
    expect(
      resolveChatOnlyPermission({
        ...chat,
        host_levels: { ...levels, ask: { state: "unverified" } },
      }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
  });
  it("migration is a proposal of ask / standard / no network, never authorization", () => {
    const proposals = migrationGrantProposal([g.grantee, human, g.grantee]);
    expect(proposals).toEqual(
      [g.grantee, human]
        .sort()
        .map((grantee) => ({ grantee, level: "ask", budget: "standard", tool_network: false })),
    );
    expect(
      resolveEffectiveGrant({ ...base, document: { ...doc, grants: [] }, roster: proposals }).ok,
    ).toBe(false);
  });
});

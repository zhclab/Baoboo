// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { v7 as uuidv7 } from "uuid";
import {
  canonicalTeamDocument,
  teamSetCanonical,
  teamSigningBytes,
  type SignedGrantDocument,
  type TeamDocument,
  type TeamGrant,
} from "@baoboo/protocol";
import { approverKeyId } from "../src/session-bind/grants-crypto.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { teamAnchorPlace } from "../src/session-bind/grants-team-store.js";
import { makeGrantRig, person, type GrantRig } from "./grants-rig.js";

export interface TeamRig extends GrantRig {
  sender: { ai_id: string; device_id: string };
  team_id: string;
  computer_id: string;
  mk(): GrantStore;
  senderDoc: TeamDocument;
}

export async function makeTeamRig(
  o: {
    extra_reads?: string[];
    permission_mode?: TeamGrant["permission_mode"];
    set_digest?: string;
  } = {},
): Promise<TeamRig> {
  const r = makeGrantRig();
  const computer = uuidv7();
  const team = uuidv7();
  const sender = { ai_id: uuidv7(), device_id: uuidv7() };
  const mk = (): GrantStore =>
    r.storeWith({
      teamAnchors: [
        teamAnchorPlace(path.join(r.dir, "team.anchor"), "folder"),
        teamAnchorPlace(path.join(r.root, "state", "team-anchor", "ai.0000"), "outer"),
      ],
      computerId: () => computer,
    });
  if ((await r.add([person("Bob", "23456789")], { store: mk() })) !== "allowed")
    throw new Error("friend document");
  const k = JSON.parse(fs.readFileSync(path.join(r.keyDir, "approval.key"), "utf8")) as {
    pkcs8: string;
  };
  const key = crypto.createPrivateKey({
    key: Buffer.from(k.pkcs8, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const s = mk();
  const friend = s.read().document!;
  const issued = "2026-11-01T00:00:00.000Z";
  const rowFor = (
    grantee: { ai_id: string; device_id: string },
    name: string,
    id: string,
  ): TeamGrant => ({
    grant_id: uuidv7(),
    rev: 1,
    kind: "team",
    origin: "local_owner",
    team_id: team,
    grantee: grantee.ai_id,
    grantee_baoboo_id: id,
    grantee_name: name,
    grantee_owner_id: r.inst.owner_id,
    grantee_device_id: grantee.device_id,
    computer_id: computer,
    max_hops: 3,
    handovers_per_day: 100,
    extra_reads: o.extra_reads ?? [],
    permission_mode: o.permission_mode ?? "acceptEdits",
    issued_at: issued,
    issued_epoch: 1,
  });
  const recvRows = [rowFor(sender, "Lead", "10000001")];
  const sendRows = [
    rowFor({ ai_id: r.inst.ai_id, device_id: r.inst.device_id }, "Worker", "10000009"),
  ];
  const members = [
    { ai_id: r.inst.ai_id, device_id: r.inst.device_id, team: recvRows },
    { ai_id: sender.ai_id, device_id: sender.device_id, team: sendRows },
  ];
  const team_set = {
    digest:
      o.set_digest ?? crypto.createHash("sha256").update(teamSetCanonical(members)).digest("hex"),
    members: members.map((m) => ({ ai_id: m.ai_id, device_id: m.device_id })),
  };
  const senderDoc: TeamDocument = {
    v: 1,
    ai_id: sender.ai_id,
    device_id: sender.device_id,
    owner_id: r.inst.owner_id,
    computer_id: computer,
    epoch: 1,
    folded_rev_seq: 0,
    issued_at: issued,
    approvers: friend.approvers.map((a) => ({ ...a, added_epoch: 1 })),
    team: sendRows,
    team_set,
  };
  const doc: TeamDocument = {
    v: 1,
    ai_id: r.inst.ai_id,
    device_id: r.inst.device_id,
    owner_id: r.inst.owner_id,
    computer_id: computer,
    epoch: 1,
    folded_rev_seq: 0,
    issued_at: issued,
    approvers: friend.approvers.map((a) => ({ ...a, added_epoch: 1 })),
    team: recvRows,
    team_set,
  };
  const canonical = canonicalTeamDocument(doc);
  const pub = String(crypto.createPublicKey(key).export({ format: "jwk" }).x);
  const signed: SignedGrantDocument = {
    doc: canonical,
    sig: {
      key_id: approverKeyId(pub),
      alg: "ed25519",
      sig: crypto.sign(null, Buffer.from(teamSigningBytes(canonical)), key).toString("base64url"),
    },
  };
  const c = s.commitTeamDocument(signed, "fresh", { deviceKey: r.device });
  if (!c.ok) throw new Error(`team commit: ${c.reason}`);
  return Object.assign(r, { sender, team_id: team, computer_id: computer, mk, senderDoc });
}

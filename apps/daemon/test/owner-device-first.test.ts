// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalGrantDocument } from "@baoboo/protocol";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { describeApproval } from "../src/session-bind/grants-content.js";
import { ProposalError, proposeOwnerDevice } from "../src/session-bind/grants-propose.js";
import { makeGrantRig, person, type GrantRig } from "./grants-rig.js";
import { makeDevice } from "./kit.js";

const HELPER = process.env.BAOBOO_TEST_APPROVE_HELPER;
const canRunHelper =
  !!HELPER && process.platform === "darwin" && fs.existsSync(path.resolve(HELPER));
const helperDescribe = (req: unknown) => {
  const r = spawnSync(path.resolve(HELPER!), [], {
    input: JSON.stringify(req) + "\n",
    encoding: "utf8",
    timeout: 15_000,
  });
  return JSON.parse(r.stdout.trim()) as Record<string, unknown>;
};

let rig: GrantRig | undefined;
afterEach(() => {
  rig?.cleanup();
  rig = undefined;
});
const dev = makeDevice("Zoe's MacBook");
const asDevice = () => ({
  key_id: dev.keyId,
  alg: "ed25519" as const,
  public_key: dev.publicKey,
  name: dev.name,
});

describe("the owner's own app on a store nobody has been allowed in yet", () => {
  it("proposes a fresh document with the one device, shows the device card, and signs it", async () => {
    rig = makeGrantRig();
    const store = rig.store();
    const view = store.read();
    expect(view.state).toBe("missing");
    const p = proposeOwnerDevice(view, rig.inst, asDevice())!;
    expect(p.mode).toBe("fresh");
    const next = p.next as never as {
      grants: unknown[];
      owner_rows: Array<{ devices: unknown[] }>;
    };
    expect(next.grants).toEqual([]);
    expect(next.owner_rows[0]!.devices).toHaveLength(1);
    const want = describeApproval(null, p.next as never, rig.hints);
    expect(want).toMatchObject({
      ok: true,
      card: {
        kind: "device",
        question: "Let this Baoboo app give your AIs instructions?",
        allow: "Allow",
      },
    });
    if (canRunHelper)
      expect(
        helperDescribe({ v: 2, op: "describe", next_doc: p.next_doc, hints: rig.hints }),
      ).toEqual(want);
    expect(
      (
        await approveProposal({
          store,
          proposal: p,
          channel: rig.channel,
          deviceKey: rig.device,
          keyDir: rig.keyDir,
          hints: rig.hints,
        })
      ).result,
    ).toBe("allowed");
    const after = store.read();
    expect(after.state).toBe("ok");
    expect(after.effective!.owner_rows).toMatchObject([
      { kind: "owner_devices", devices: [{ key_id: dev.keyId }] },
    ]);
    expect(proposeOwnerDevice(after, rig.inst, asDevice())).toBeUndefined();
    expect(await rig.add([person("Bob", "22223333")])).toBe("allowed");
    expect(store.read().effective!.owner_rows).toHaveLength(1);
  });

  it("still refuses a damaged or rolled-back store", () => {
    rig = makeGrantRig();
    const view = rig.store().read();
    for (const state of ["damaged", "rolled_back"] as const)
      expect(() => proposeOwnerDevice({ ...view, state }, rig!.inst, asDevice())).toThrow(
        ProposalError,
      );
  });

  it("a first document that adds a device with a grant or with a second device is still refused", async () => {
    rig = makeGrantRig();
    const p = proposeOwnerDevice(rig.store().read(), rig.inst, asDevice())!;
    const next = structuredClone(p.next) as never as {
      grants: unknown[];
      owner_rows: Array<{ devices: unknown[] }>;
    };
    const other = makeDevice("Other");
    next.owner_rows[0]!.devices.push({
      key_id: other.keyId,
      alg: "ed25519",
      public_key: other.publicKey,
      name: other.name,
      added_epoch: (p.next as { epoch: number }).epoch,
    });
    expect(describeApproval(null, next as never)).toMatchObject({
      ok: false,
      reason: "first_with_device",
    });
    const withGrant = structuredClone(p.next) as never as { grants: unknown[] };
    const g = proposeOwnerDevice;
    void g;
    const first = (await import("../src/session-bind/grants-propose.js")).proposeAddAtAsk(
      rig.store().read(),
      rig.inst,
      [person("Bob", "22223333")],
    )!;
    withGrant.grants = (first.next as { grants: unknown[] }).grants;
    expect(describeApproval(null, withGrant as never)).toMatchObject({
      ok: false,
      reason: "first_with_device",
    });
    if (canRunHelper) {
      for (const doc of [next, withGrant])
        expect(
          helperDescribe({ v: 2, op: "describe", next_doc: JSON.stringify(doc), hints: {} }).ok,
        ).toBe(false);
      void canonicalGrantDocument;
    }
  });
});

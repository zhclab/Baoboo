// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalGrantDocument, ownerDeviceCode } from "@baoboo/protocol";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { describeApproval } from "../src/session-bind/grants-content.js";
import { proposeChange, proposeOwnerDevice } from "../src/session-bind/grants-propose.js";
import { makeGrantRig, person, type GrantRig } from "./grants-rig.js";
import { makeDevice } from "./kit.js";

const HELPER = path.resolve(__dirname, "../native/approve-helper/prebuilt/baoboo-approve-helper");
const canRunHelper = process.platform === "darwin" && fs.existsSync(HELPER);
const helperDescribe = (req: unknown) => {
  const r = spawnSync(HELPER, [], {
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
const asDevice = (d = dev) => ({
  key_id: d.keyId,
  alg: "ed25519" as const,
  public_key: d.publicKey,
  name: d.name,
});

describe("allowing a device is one window with a code", () => {
  it("the card includes the question, device, code, and guidance; the helper shows the same card", async () => {
    rig = makeGrantRig();
    expect(await rig.add([person("Bob", "22223333")])).toBe("allowed");
    const store = rig.store();
    const view = store.read();
    const p = proposeOwnerDevice(view, rig.inst, asDevice())!;
    expect(p.mode).toBe("successor");
    const code = ownerDeviceCode(dev.keyId);
    const want = describeApproval(view.document as never, p.next as never, rig.hints);
    expect(want).toMatchObject({
      ok: true,
      card: {
        kind: "device",
        question: "Let this Baoboo app give your AIs instructions?",
        note: `Messages you send from "Zoe's MacBook" will reach your shared conversations as if you typed them. Check that this code matches: ${code}.`,
        allow: "Allow",
      },
    });
    if (want.ok) expect(want.card.rows).toContain(`Code: ${code}`);
    if (canRunHelper) {
      const got = helperDescribe({
        v: 2,
        op: "describe",
        prev_doc: canonicalGrantDocument(view.document!),
        next_doc: p.next_doc,
        hints: rig.hints,
      });
      expect(got).toEqual(want);
    }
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
    expect(after.document!.v).toBe(2);
    expect(after.effective!.owner_rows).toMatchObject([
      { kind: "owner_devices", devices: [{ key_id: dev.keyId }] },
    ]);
    expect(proposeOwnerDevice(after, rig.inst, asDevice())).toBeUndefined();
  });

  it("refused by the window: a device added together with anything else, two at once, a first document with a device and a grant, a key under another id", async () => {
    rig = makeGrantRig();
    expect(await rig.add([person("Bob", "22223333")])).toBe("allowed");
    const view = rig.store().read();
    const p = proposeOwnerDevice(view, rig.inst, asDevice())!;
    const next = p.next as never as {
      owner_rows: Array<{ devices: unknown[] }>;
      grants: unknown[];
    };
    const other = makeDevice("Other");
    const two = structuredClone(next);
    two.owner_rows[0]!.devices = [
      ...two.owner_rows[0]!.devices,
      { ...asDevice(other), added_epoch: (p.next as { epoch: number }).epoch },
    ];
    expect(describeApproval(view.document as never, two as never)).toMatchObject({
      ok: false,
      reason: "too_many",
    });
    const wrongId = structuredClone(next);
    (wrongId.owner_rows[0]!.devices[0] as { public_key: string }).public_key = other.publicKey;
    expect(describeApproval(view.document as never, wrongId as never)).toMatchObject({
      ok: false,
      reason: "device_key",
    });
    expect(describeApproval(null, next as never)).toMatchObject({
      ok: false,
      reason: "first_with_device",
    });
    if (canRunHelper)
      expect(
        helperDescribe({
          v: 2,
          op: "describe",
          prev_doc: canonicalGrantDocument(view.document!),
          next_doc: JSON.stringify(wrongId),
          hints: {},
        }).ok,
      ).toBe(false);
  });
});

describe("the device list stays, and goes only by the owner's word", () => {
  it("a friend's later change carries it; taking one away needs no window and stays away; a stop keeps the list", async () => {
    rig = makeGrantRig();
    expect(await rig.add([person("Bob", "22223333")])).toBe("allowed");
    const store = rig.store();
    await approveProposal({
      store,
      proposal: proposeOwnerDevice(store.read(), rig.inst, asDevice())!,
      channel: rig.channel,
      deviceKey: rig.device,
      keyDir: rig.keyDir,
      hints: rig.hints,
    });
    const bob = store.read().effective!.grants[0]!.grantee;
    expect(await rig.change(bob, { budget: "heavy" }, { store })).toBe("allowed");
    expect(store.read().effective!.owner_rows).toMatchObject([{ kind: "owner_devices" }]);
    const shown = rig.shown.length;
    expect(store.narrow(rig.device, { kind: "owner_device_off", key_id: dev.keyId })).toMatchObject(
      { ok: true },
    );
    expect(rig.shown.length).toBe(shown);
    expect(store.read().effective!.owner_devices_off).toEqual([dev.keyId]);
    const p = proposeChange(store.read(), rig.inst, bob, { budget: "light" });
    expect((p.next as { owner_rows?: unknown }).owner_rows).toBeUndefined();
    rig.cleanup();
    rig = makeGrantRig();
    expect(await rig.add([person("Bob", "22223333")])).toBe("allowed");
    const s2 = rig.store();
    await approveProposal({
      store: s2,
      proposal: proposeOwnerDevice(s2.read(), rig.inst, asDevice())!,
      channel: rig.channel,
      deviceKey: rig.device,
      keyDir: rig.keyDir,
      hints: rig.hints,
    });
    expect(s2.stop(rig.device)).toMatchObject({ ok: true });
    const v = s2.read();
    expect(v.effective!.stopped).toBe(true);
    expect(v.effective!.owner_rows).toMatchObject([{ kind: "owner_devices" }]);
  });
});

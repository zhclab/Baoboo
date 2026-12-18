// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { ID_PINS_FILE, IdPins } from "../src/session-bind/id-pins.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const dirs: string[] = [];
let rig: GrantRig | undefined;
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  rig?.cleanup();
  rig = undefined;
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pins-"));
  dirs.push(d);
  return d;
};
const ANN = "0190a000-0000-7000-8000-00000000a001";
const MAL = "0190a000-0000-7000-8000-00000000b002";

describe("IdPins", () => {
  it("first seen wins, both ways, and a mismatch never overwrites the pin", () => {
    const d = tmp();
    const p = new IdPins(d);
    expect(
      p.see([
        { actorId: ANN, handle: "1234 5678" },
        { actorId: MAL, handle: "87654321" },
      ]),
    ).toEqual([{ ok: true }, { ok: true }]);
    expect(p.check(MAL, "12345678")).toMatchObject({
      ok: false,
      why: "account_has_other_id",
      pinned: "87654321",
    });
    expect(p.see([{ actorId: uuidv7(), handle: "12345678" }])[0]).toMatchObject({
      ok: false,
      why: "id_has_other_account",
      pinned: ANN,
    });
    expect(p.check(ANN.toUpperCase(), "99999999")).toMatchObject({
      ok: false,
      why: "account_has_other_id",
    });
    expect(new IdPins(d).check(ANN, "12345678")).toEqual({ ok: true });
    expect(fs.statSync(path.join(d, ID_PINS_FILE)).mode & 0o777).toBe(0o600);
  });
  it("a pair with no Baoboo ID is not judged and not pinned", () => {
    const p = new IdPins(tmp());
    expect(p.see([{ actorId: ANN, handle: undefined }])).toEqual([{ ok: true }]);
    expect(p.see([{ actorId: ANN, handle: "11112222" }])).toEqual([{ ok: true }]);
  });
});

describe("a pin record that cannot be read", () => {
  for (const [name, bytes] of [
    ["cut short", '{"v":1,"ids":{"' + ANN + '":"1234'],
    ["not JSON", "garbage"],
    ["another version", JSON.stringify({ v: 2, ids: {} })],
    ["ids not a map", JSON.stringify({ v: 1, ids: ["12345678"] })],
    ["an ID that is not digits", JSON.stringify({ v: 1, ids: { [ANN]: { x: 1 } } })],
    ["empty", ""],
  ] as const)
    it(`${name}: nothing is judged ok and the file is never written over`, () => {
      const d = tmp();
      const f = path.join(d, ID_PINS_FILE);
      fs.writeFileSync(f, bytes, { mode: 0o600 });
      const p = new IdPins(d);
      expect(p.see([{ actorId: MAL, handle: "12345678" }])).toEqual([
        { ok: false, why: "pins_unreadable", pinned: "" },
      ]);
      expect(p.check(ANN, "12345678")).toMatchObject({ ok: false, why: "pins_unreadable" });
      expect(fs.readFileSync(f, "utf8")).toBe(bytes);
    });
  it("a pin file that is a folder (cannot be read) is refused too; only a missing file is a fresh start", () => {
    const d = tmp();
    fs.mkdirSync(path.join(d, ID_PINS_FILE));
    expect(new IdPins(d).see([{ actorId: MAL, handle: "12345678" }])[0]).toMatchObject({
      ok: false,
      why: "pins_unreadable",
    });
    expect(new IdPins(tmp()).see([{ actorId: MAL, handle: "12345678" }])[0]).toEqual({ ok: true });
  });
});

describe("a grant names the account and its Baoboo ID", () => {
  it("a message whose Baoboo ID is not the one the owner approved is refused; the approved one passes", async () => {
    const r = (rig = makeGrantRig());
    const bob = person("Bob", "23456789");
    await r.add([bob]);
    const ev = (handle?: string) =>
      evaluateGrant(r.store(), {
        sender: { id: bob.actor_id, type: "human", ...(handle ? { handle } : {}) },
        conversation_id: uuidv7(),
        conversation_type: "dm",
        project_dir: r.project,
        host_levels: ALL_SUPPORTED,
      });
    expect(ev("2345 6789")).toMatchObject({ ok: true, level: "ask" });
    expect(ev()).toMatchObject({ ok: true });
    expect(ev("99887766")).toMatchObject({ ok: false, reason: "permission_changed" });
  });
});

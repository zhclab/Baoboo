// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  HOST_MEASURED_FORMAT,
  HOST_MEASURED_ROUTE,
  MEASURED_LEVELS,
  MEASURED_MAX_LIFETIME_MS,
  measuredSerialOf,
  signHostMeasured,
  verifyHostMeasured,
  type MeasuredBodyJson,
} from "../src/host-measured.js";

const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const der = publicKey.export({ format: "der", type: "spki" });
const PUB = der.subarray(der.length - 32).toString("base64");
const now = new Date("2026-12-10T12:00:00.000Z");
const body = (serial: number): MeasuredBodyJson => ({
  format: HOST_MEASURED_FORMAT,
  serial,
  issued_at: now.toISOString(),
  expires_at: new Date(now.getTime() + MEASURED_MAX_LIFETIME_MS).toISOString(),
  entries: [
    {
      platform: "darwin",
      host: "claude-code",
      version: "2.1.400",
      rules: ["registry", "transcript", "stream"],
      levels: ["ask"],
      integrity: "sha512-" + Buffer.alloc(64, 1).toString("base64"),
      evidence: {
        "result.json": "a".repeat(64),
        "ask-tmp.json": "b".repeat(64),
        "ask-home.json": "c".repeat(64),
      },
    },
  ],
});

describe("host-measured", () => {
  it("round trip: signed, verified, its serial readable unverified", () => {
    const env = signHostMeasured(body(7), privateKey);
    const r = verifyHostMeasured(env, { publicKeys: [PUB], now, minSerialExclusive: 6 });
    expect(r.ok && r.body.serial).toBe(7);
    expect(r.ok && r.body.entries[0]!.levels).toEqual(["ask"]);
    expect(measuredSerialOf(env)).toBe(7);
    expect(measuredSerialOf({ payload: "%%" })).toBeUndefined();
    expect(verifyHostMeasured(env, { publicKeys: [PUB], now, minSerialExclusive: 7 })).toEqual({
      ok: false,
      reason: "rollback",
    });
  });
  it("the route and the one level are fixed", () => {
    expect(HOST_MEASURED_ROUTE).toBe("/v1/host-measured");
    expect([...MEASURED_LEVELS]).toEqual(["ask"]);
  });
});

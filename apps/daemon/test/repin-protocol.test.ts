// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DescribeRepinRequestSchema,
  REPIN_ENVELOPE_FIELDS,
  RepinRequestSchema,
} from "../src/session-bind/helper-protocol-repin.js";
// @ts-expect-error
import { buildVectors } from "./vectors/gen-helper-protocol-vectors.mjs";
import { callableHelper } from "./callable-helper.js";
import { onlyOn } from "./platform-skip.js";

const here = import.meta.dirname;
const HELPER = callableHelper(
  path.resolve(here, "../native/approve-helper/prebuilt/baoboo-approve-helper"),
);
const V = JSON.parse(
  fs.readFileSync(path.join(here, "vectors/helper-repin-vectors.json"), "utf8"),
) as {
  fields: Record<string, Record<string, [string, boolean]>>;
  requests: Array<{ name: string; line: string; accept: boolean }>;
};

describe("the repin request schema", () => {
  it("the daemon's schema accepts exactly the vectors marked accept", () => {
    for (const r of V.requests) {
      const j = JSON.parse(r.line) as { op?: string };
      const schema = j.op === "describe_repin" ? DescribeRepinRequestSchema : RepinRequestSchema;
      expect(schema.safeParse(j).success, r.name).toBe(r.accept);
    }
  });

  it("the field tables agree: the daemon's, these vectors', and the shared vectors' (the one envelope)", () => {
    expect(V.fields).toEqual(REPIN_ENVELOPE_FIELDS);
    const shared = (buildVectors() as { fields: Record<string, unknown> }).fields;
    expect({ repin: shared.repin, describe_repin: shared.describe_repin }).toEqual(
      REPIN_ENVELOPE_FIELDS,
    );
  });

  });

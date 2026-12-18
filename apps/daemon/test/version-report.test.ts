// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEAM_FOR_RELEASE } from "../src/team/release-switch.js";
import {
  ASK_FOR_FRIENDS,
  CODEX_ASK_FOR_FRIENDS,
  SANDBOX_FOR_FRIENDS,
} from "../src/tasks/admission.js";
import { HERMES_LEVELS_FOR_FRIENDS } from "../src/tasks/hermes-task.js";
import { CODRIVE_IN_RELEASE, SANDBOX_IN_RELEASE } from "@baoboo/protocol";
import { LEGACY_OWNER_RUNS_UNTIL_PL10 } from "../src/adapters/policy.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";
import { canonicalJson, hostRulesId, versionReport } from "../src/version-report.js";
import { main } from "../src/cli.js";

describe("version report", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the switches as compiled and the measured-versions table by id", () => {
    const r = versionReport();
    expect(r.switches).toEqual({
      ASK_FOR_FRIENDS,
      LEGACY_OWNER_RUNS_UNTIL_PL10,
      TEAM_FOR_RELEASE,
      CODEX_ASK_FOR_FRIENDS,
      SANDBOX_FOR_FRIENDS,
      HERMES_LEVELS_FOR_FRIENDS,
      SANDBOX_IN_RELEASE,
      CODRIVE_IN_RELEASE,
    });
    expect(r.measured_versions).toEqual({
      id: hostRulesId(BUILTIN_HOST_RULES),
      serial: BUILTIN_HOST_RULES.serial,
    });
    expect(r.release_build).toBe(false);
    expect(r.official_server_only).toBe(false);
    expect(typeof r.version).toBe("string");
  });

  it("the id is the sha256 of the table as sorted-key JSON (what the release tooling computes from release-switches.json)", () => {
    const t = {
      serial: 0,
      hosts: { "claude-code": { stream: ["1"], registry: ["1"], transcript: ["1"] } },
    };
    const json =
      '{"hosts":{"claude-code":{"registry":["1"],"stream":["1"],"transcript":["1"]}},"serial":0}';
    expect(canonicalJson(t)).toBe(json);
    expect(hostRulesId(t)).toBe(`sha256:${crypto.createHash("sha256").update(json).digest("hex")}`);
  });

  it("`baoboo --version --json` prints the report; `baoboo --version` is unchanged", async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    expect(await main(["--version", "--json"])).toBe(0);
    expect(JSON.parse(out.join(""))).toEqual(versionReport());
    out.length = 0;
    expect(await main(["--version"])).toBe(0);
    expect(out.join("")).toMatch(/^baoboo \S+ \(commit \S+\)\n$/);
  });
});

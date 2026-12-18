// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { hostGuardConfig } from "../src/core/host-guard.js";
import { admitMeasuringCanary, isMeasuringCanaryPath } from "./measuring-canary.js";

const M = "/Users/x/.test-login";
const RUN = "/private/var/T/baoboo-test-run-rh-AbC123";
const PID = 90802;
const KEY = `${PID}.${"ab12".repeat(8)}.key`;
const enc = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");

describe("isMeasuringCanaryPath", () => {
  it("admits the planted session's transcript folder and its own pid's two session files", () => {
    expect(
      isMeasuringCanaryPath(M, RUN, PID, `${M}/projects/${enc(`${RUN}/tmp/canary-project-x1`)}`),
    ).toBe(true);
    expect(isMeasuringCanaryPath(M, RUN, PID, `${M}/sessions/${PID}.json`)).toBe(true);
    expect(isMeasuringCanaryPath(M, RUN, PID, `${M}/sessions/${KEY}`)).toBe(true);
  });
  it("refuses everything else in the test login", () => {
    for (const p of [
      `${M}/.credentials.json`,
      `${M}/settings.json`,
      `${M}/projects`,
      `${M}/sessions`,
      `${M}/projects/${enc("/Users/x/real-project")}`,
      `${M}/projects/${enc(`${RUN}/tmp/canary-project-p`)}/../other`,
      `${M}/projects/${enc(`${RUN}-other/tmp/canary-project-p`)}`,
      `${M}/projects/${enc(`${RUN}/tmp/other-p`)}`,
      `${M}/projects/${enc(`${RUN}/tmp/canary-project-p`)}/abc.jsonl`,
      `${M}/sessions/${PID}.json.bak`,
      `${M}/sessions/x/${PID}.json`,
      `${M}/sessions/1.json`,
      `${M}/sessions/${PID + 1}.json`,
      `${M}/sessions/${PID}0.json`,
      `${M}/sessions/1.${"ab12".repeat(8)}.key`,
      `/Users/x/.claude/projects/${enc(`${RUN}/tmp/canary-project-p`)}`,
    ])
      expect(isMeasuringCanaryPath(M, RUN, PID, p), p).toBe(false);
  });
  it("admits no project folder when the run has no root, and no session file without a whole pid", () => {
    expect(
      isMeasuringCanaryPath(
        M,
        undefined,
        PID,
        `${M}/projects/${enc(`${RUN}/tmp/canary-project-p`)}`,
      ),
    ).toBe(false);
    for (const pid of [0, -1, 1.5, Number.NaN])
      expect(isMeasuringCanaryPath(M, RUN, pid, `${M}/sessions/${pid}.json`), String(pid)).toBe(
        false,
      );
  });
  it("refuses outright when no test login is admitted", () => {
    expect(hostGuardConfig()?.measuring).toBeUndefined();
    expect(() => admitMeasuringCanary([`${M}/sessions/${PID}.json`], RUN, PID)).toThrow(
      /no test login/,
    );
  });
  it("the product's guard has no way to widen itself (the helper lives under test/, never in src/)", () => {
    const src = fs.readFileSync(new URL("../src/core/host-guard.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/admitMeasuringCanary|isMeasuringCanaryPath/);
  });
});

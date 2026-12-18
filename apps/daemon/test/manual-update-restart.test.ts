// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { readinessGuidance, restartRecovery } from "../src/commands/install-readiness.js";
import type { RestartObservation } from "../src/commands/install-readiness.js";
import {
  readServiceChoice,
  rememberServiceChoice,
  restartLoginService,
} from "../src/commands/service.js";
import { updateCommand } from "../src/commands/update.js";
import { acquireLock, anyRunning } from "../src/core/lock.js";
import { shortHome } from "./helpers.js";
import { makeTestReleaseKey, signingFetch } from "./release-test-key.js";

const manualRecovery = /Terminal window[\s\S]*Control-C[\s\S]*\n {2}baoboo run(?:\n|$)/i;

const restartCases = (["darwin", "linux"] as const).flatMap((platform) =>
  ([undefined, "on", "off"] as const).flatMap((choice) =>
    [false, true].map((running) => ({ platform, choice, running })),
  ),
);

it.each(restartCases)(
  "no usable login job: $platform choice=$choice live=$running",
  async ({ platform, choice, running }) => {
    const home = shortHome();
    const userHome = shortHome();
    if (choice) rememberServiceChoice(home, choice);
    const launch: string[][] = [];
    const observed: RestartObservation[] = [];
    await restartLoginService(
      {
        platform,
        userHome,
        uid: 501,
        env: { HOME: userHome },
        launchctl: async (args) => {
          launch.push(args);
          return { code: 1, out: "Could not find service" };
        },
      },
      {
        home,
        why: "update",
        running: () => running,
        observe: (proof) => observed.push(proof),
      },
    );
    expect(observed).toHaveLength(1);
    const [proof] = observed;
    if (running) {
      expect(proof).toEqual({ kind: "refused", reason: "not_stopped" });
      if (proof?.kind === "refused")
        expect(readinessGuidance(restartRecovery(proof, "9.0.0"))).toMatch(manualRecovery);
    } else {
      expect(proof).toEqual(
        choice === "off" ? { kind: "refused", reason: "declined" } : { kind: "none" },
      );
    }
    expect(readServiceChoice(home) ?? undefined).toBe(choice);
    expect(launch.filter(([verb]) => verb !== "print")).toEqual([]);
    if (choice === "off") expect(launch).toEqual([]);
  },
);

it("a signed fixture hand update tells the opted-out owner how to replace the answering copy", async () => {
  const home = shortHome();
  const engine = path.join(home, "agents", "fixture");
  fs.mkdirSync(engine, { recursive: true });
  rememberServiceChoice(home, "off");
  const release = acquireLock(path.join(engine, "engine.lock"), "run");
  expect(release).toBeTypeOf("function");
  try {
    expect(anyRunning(home)).toBe(true);
    const key = makeTestReleaseKey();
    const lines: string[] = [];
    expect(
      await updateCommand({
        home,
        env: {
          ...process.env,
          BAOBOO_DL_BASE: "https://downloads.example.invalid",
          BAOBOO_HOME: home,
        },
        fetch: signingFetch(key, async (url) =>
          String(url).endsWith("/latest.json")
            ? new Response(JSON.stringify({ version: "9.0.0", sha256: "a".repeat(64) }))
            : new Response("#!/bin/sh\nexit 0\n"),
        ),
        releaseKeys: [key.pub],
        out: (line) => lines.push(line),
      }),
    ).toBe(0);
    expect(anyRunning(home)).toBe(true);
    expect(readServiceChoice(home)).toBe("off");
    expect(lines.join("\n")).toMatch(manualRecovery);
  } finally {
    release?.();
  }
});

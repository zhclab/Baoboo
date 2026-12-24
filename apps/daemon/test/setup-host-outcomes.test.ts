// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { encodePairingToken, SETUP_BY_TOKEN } from "@baoboo/protocol";
import { RESTART_SENTENCE, setupCommand } from "../src/commands/setup.js";
import {
  readinessDecision,
  readinessGuidance,
  type ReadinessObservation,
} from "../src/commands/install-readiness.js";
import { ConfigStore } from "../src/core/config.js";
import { versionInfo } from "../src/version.js";

const readyCases = [
  { code: 0, reason: "ready", version: "0.3.1" },
  { code: 1, reason: "no_reply" },
  { code: 2, reason: "other_version", version: "0.2.9" },
  { code: 3, reason: "starting" },
] as const satisfies readonly ReadinessObservation[];
const modes = ["service", "manual", "linux"] as const;
const agent = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
const token = encodePairingToken(new Uint8Array(16).fill(7));
const skipped =
  "You skipped setting up Baoboo in Claude Code. To run that step, run:\n  baoboo setup";
const failed =
  "Baoboo couldn't set up its tools in Claude Code. Follow the step above, then run this again:\n  baoboo setup";

async function run(input: {
  short: boolean;
  mode: (typeof modes)[number];
  ready: ReadinessObservation;
  host: "connected" | "skipped" | "absent" | "failed";
  open?: "none" | "known" | "unknown";
  service?: 0 | 1;
}) {
  const { short, mode, ready, host, open, service = 0 } = input;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-setup-host-"));
  try {
    const cwd = path.join(home, "open-project");
    fs.mkdirSync(cwd);
    const pair = () => new ConfigStore(home).upsertAgent(agent, "https://audit.example.invalid");
    if (!short) pair();
    const lines: string[] = [];
    const order: string[] = [];
    const rc = await setupCommand({
      home,
      env: { HOME: home, PATH: "/usr/bin:/bin", BAOBOO_CLAUDE_BIN: "/audit-claude" },
      noConnect: host === "skipped",
      noService: mode === "manual",
      ...(short ? { token } : {}),
      out: (line) => {
        lines.push(line);
        order.push(line);
      },
      deps: {
        pair: async () => {
          pair();
        },
        openUrl: () => {},
        hostsFound: () => (host === "absent" ? [] : ["claude-code"]),
        claudeRuns: async () => true,
        connect: () => {
          if (host === "failed") throw new Error("fixture");
          return { changed: true };
        },
        service: async () => ({ code: service, changed: false }),
        confirmFriends: async () => {
          order.push("checked friends");
          return "none";
        },
        ready: async () => ready,
        openClaudeSessions: () => {
          order.push("checked conversations");
          return open === "unknown"
            ? undefined
            : open === "known"
              ? [{ pid: 11, cwd, startedAt: Date.UTC(2026, 11, 16) }]
              : [];
        },
        nodeVersion: "22.23.3",
        platform: mode === "linux" ? "linux" : "darwin",
      },
    });
    const effective = mode === "linux" ? "service" : mode;
    const closing =
      ready.code === 0
        ? undefined
        : readinessGuidance(
            readinessDecision(ready, effective, {
              expected: versionInfo().version,
              attempt: effective === "service" ? (service === 0 ? "yes" : "failed") : "no",
            }),
          );
    return { lines, order, rc, closing };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

it("reopen and share guidance follow friend approval regardless of startup outcome (432 cases)", async () => {
  let cases = 0;
  const losses: unknown[] = [];
  for (const short of [false, true])
    for (const mode of modes)
      for (const service of [0, 1] as const)
        for (const ready of readyCases)
          for (const open of ["none", "known", "unknown"] as const)
            for (const host of ["absent", "connected", "failed"] as const) {
              const { lines, order, rc, closing } = await run({
                short,
                mode,
                service,
                ready,
                open,
                host,
              });
              const reads = order.filter((line) => line === "checked conversations");
              const reminder = lines.some(
                (line) =>
                  line.includes("open-project") ||
                  line === RESTART_SENTENCE ||
                  line === SETUP_BY_TOKEN.reopenMaybe,
              );
              const share = lines.some((line) => line.includes("!baoboo share"));
              const done = lines.some(
                (line) => line.startsWith("Done.") || line === SETUP_BY_TOKEN.done,
              );
              const friendsFirst =
                mode === "linux" ||
                !reads.length ||
                order.indexOf("checked friends") < order.indexOf("checked conversations");
              if (
                rc !== 0 ||
                reads.length !== Number(host === "connected") ||
                reminder !== (host === "connected" && open !== "none") ||
                share !== (host === "connected" && !short) ||
                !friendsFirst ||
                (closing !== undefined && (lines.at(-1) !== closing || done))
              )
                losses.push({ short, mode, service, ready: ready.code, open, host });
              cases++;
            }
  expect(cases).toBe(432);
  expect({ losses: losses.length, first: losses[0] }).toEqual({ losses: 0, first: undefined });
}, 30_000);

it("incomplete-host next steps are preserved without saying Done (72 cases)", async () => {
  let cases = 0;
  const losses: unknown[] = [];
  for (const short of [false, true])
    for (const mode of modes)
      for (const ready of readyCases)
        for (const host of ["skipped", "absent", "failed"] as const) {
          const { lines, order, rc, closing } = await run({ short, mode, ready, host });
          const advice = lines.findIndex((line) =>
            host === "skipped"
              ? line === skipped
              : host === "absent"
                ? short
                  ? line === SETUP_BY_TOKEN.noClaude
                  : line.startsWith("Not finished yet.")
                : short
                  ? line === SETUP_BY_TOKEN.toolsFailed("fixture")
                  : line === failed,
          );
          const done = lines.some(
            (line) => line.startsWith("Done.") || line === SETUP_BY_TOKEN.done,
          );
          if (
            rc !== 0 ||
            advice < 0 ||
            done ||
            order.includes("checked conversations") ||
            (closing !== undefined && (lines.at(-1) !== closing || advice === lines.length - 1))
          )
            losses.push({ short, mode, ready: ready.code, host, advice, last: lines.at(-1) });
          cases++;
        }
  expect(cases).toBe(72);
  expect({ losses: losses.length, first: losses[0] }).toEqual({ losses: 0, first: undefined });
}, 30_000);

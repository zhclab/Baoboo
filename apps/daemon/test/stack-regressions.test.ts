// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodePairingToken } from "@baoboo/protocol";
import { afterEach, expect, it, vi } from "vitest";
import {
  INCONCLUSIVE,
  NO_REPLY,
  readinessReport,
  type ReadinessObservation,
  type ServiceRefusal,
} from "../src/commands/install-readiness.js";
import { realSetupDeps, setupCommand, type SetupDeps } from "../src/commands/setup.js";
import { autoUpdateOnce } from "../src/core/auto-update.js";
import { ConfigStore } from "../src/core/config.js";
import { GateRefusal, type GateReason } from "../src/core/migrate/gate.js";
import { onProgramStart, readPending, recordInstalled } from "../src/core/update-guard.js";
import { makeTestReleaseKey, signingFetch } from "./release-test-key.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
function scratch(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-b91-stack-"));
  dirs.push(home);
  return home;
}

const from = "0.3.1";
const to = "0.3.2";
const READY = { code: 0, reason: "ready", version: from } as const;
const OTHER = { code: 2, reason: "other_version", version: "0.2.9" } as const;
const STARTING = { code: 3, reason: "starting" } as const;
const HELD = { code: 4, reason: "holder" } as const;
const REFUSAL = {
  code: 7,
  reason: "restoring",
  refusal: new GateRefusal("restoring", "Restore fixture", 2),
} as const;
const observations = [READY, NO_REPLY, OTHER, STARTING, HELD, REFUSAL, INCONCLUSIVE] as const;

const agent = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
const second = { ...agent, handle: "11112233", actor_id: "01b", device_id: "d2" };
const token = encodePairingToken(new Uint8Array(16).fill(7));
type ServiceResult = Awaited<ReturnType<SetupDeps["service"]>>;

async function setupFixture({
  short = false,
  multiple = false,
  noService = false,
  result,
  observation,
}: {
  short?: boolean;
  multiple?: boolean;
  noService?: boolean;
  result: ServiceResult;
  observation: ReadinessObservation;
}) {
  const home = scratch();
  const store = new ConfigStore(home);
  const server = "http://127.0.0.1:1";
  const lines: string[] = [];
  const approvals: string[] = [];
  if (!short) store.upsertAgent(agent, server);
  if (multiple) store.upsertAgent(second, server);
  const service = vi.fn(async () => result);
  const code = await setupCommand({
    home,
    env: {},
    out: (line) => lines.push(line),
    ...(short ? { token } : {}),
    noService,
    deps: {
      pair: async () => store.upsertAgent(agent, server),
      openUrl: () => {},
      connect: () => ({ changed: true }),
      hostsFound: () => ["claude-code"],
      claudeRuns: async () => true,
      service,
      ready: async () => observation,
      confirmFriends: async ({ device_id }) => {
        approvals.push(device_id);
        return "waiting_cli";
      },
      openClaudeSessions: () => [],
      nodeVersion: "22.23.3",
      platform: "darwin",
    },
  });
  return { code, lines, approvals, service };
}

it("still offers friends for approval when login was set up but the daemon gives no reply", async () => {
  const { code, lines, approvals } = await setupFixture({
    result: { code: 0, changed: false },
    observation: NO_REPLY,
  });
  expect(code).toBe(0);
  expect(approvals).toEqual([agent.device_id]);
  expect(lines.join("\n")).toContain("friends are waiting");
  expect(lines.at(-1)).toContain("baoboo service install");
});

it("the real approval check respects the data gate before opening an agent store", async () => {
  const home = scratch();
  fs.writeFileSync(path.join(home, "data-version.json"), "not a valid data record");
  await expect(realSetupDeps({}).confirmFriends(agent, home)).rejects.toMatchObject({
    reason: "damaged",
  });
  expect(fs.readdirSync(home)).toEqual(["data-version.json"]);
});

it.each(
  [false, true].flatMap((short) =>
    [false, true].flatMap((noService) =>
      [0, 1].flatMap((result) =>
        observations.map((observation) => ({ short, noService, result, observation })),
      ),
    ),
  ),
)(
  "checks each eligible target with token=$short, noService=$noService, service=$result, readiness=$observation.reason",
  async (options) => {
    const { code, approvals, lines, service } = await setupFixture({ ...options, multiple: true });
    expect(code).toBe(0);
    expect(approvals.toSorted()).toEqual(
      options.short ? [agent.device_id] : [agent.device_id, second.device_id],
    );
    expect(lines.filter((line) => line.includes("friends are waiting"))).toHaveLength(
      approvals.length,
    );
    expect(service).toHaveBeenCalledTimes(options.noService ? 0 : 1);
  },
);

it("offers login repair for a reason-less service failure while confirming the daemon is running", async () => {
  const { code, lines } = await setupFixture({
    result: { code: 1, changed: false },
    observation: READY,
  });
  const output = lines.join("\n");
  expect(code).toBe(0);
  expect(output).toContain("Baoboo is running now");
  expect(output).toContain("baoboo service install");
  expect(output).not.toContain("baoboo run");
});

const loginActions = {
  no_screen: "service install",
  foreign: "service status",
  other_copy: "service status",
  declined: undefined,
  refused: "service install",
  unsupported: undefined,
  unknown: "service status",
  gave_up: "service status",
  failed: "service install",
} satisfies Record<ServiceRefusal, string | undefined>;

it.each(
  [false, true].flatMap((short) =>
    [0, 1, 23].flatMap((code) => [
      ...[code, { code, changed: false }, { code, changed: true }].map((result) => ({
        short,
        result,
        action: code === 0 ? undefined : "service install",
      })),
      ...Object.entries(loginActions).map(([reason, action]) => ({
        short,
        result: { code, changed: false, reason: reason as ServiceRefusal },
        action: code === 0 ? undefined : action,
      })),
    ]),
  ),
)(
  "uses the service disposition for login repair with token=$short, service=$result",
  async ({ short, result, action }) => {
    const { code, lines } = await setupFixture({ short, result, observation: READY });
    const output = lines.join("\n");
    expect(code).toBe(0);
    expect(output.match(/^[ ]{2}baoboo service .+$/gm) ?? []).toEqual(
      action ? [`  baoboo ${action}`] : [],
    );
    expect(output).not.toContain("baoboo run");
  },
);

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 16);
const newerOffer = "0.3.4";
const key = makeTestReleaseKey();
const phases = [undefined, "requested", "verified"] as const;
const pendingStates = [
  "startup cleared",
  "missing",
  "different source",
  "different target",
  "rollback",
  "matches",
] as const;
type PendingState = (typeof pendingStates)[number];

async function checkUpdate({
  pending,
  phase,
  force,
  tooOld,
  elapsed,
  offer = false,
}: {
  pending: PendingState;
  phase: (typeof phases)[number];
  force: boolean;
  tooOld: boolean;
  elapsed: number;
  offer?: boolean;
}) {
  const home = scratch();
  if (pending !== "missing") {
    recordInstalled(home, {
      from: pending === "different source" ? "0.3.0" : from,
      to: pending === "different target" ? "0.3.3" : to,
      now,
    });
  }
  if (pending === "rollback") {
    const active = readPending(home);
    fs.writeFileSync(
      path.join(home, "update-pending.json"),
      JSON.stringify({ ...active, rollback_wanted: true }),
    );
  }
  fs.writeFileSync(
    path.join(home, "auto-update.json"),
    JSON.stringify({ checked_at: now - elapsed, restart: { from, to, phase } }),
  );
  if (pending === "startup cleared") {
    onProgramStart(home, from, now);
    expect(readPending(home)).toBeUndefined();
  }
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    throw new Error("fake manifest unavailable");
  });
  if (offer)
    fetch.mockImplementation(
      signingFetch(key, async (url) =>
        String(url).endsWith("/latest.json")
          ? Response.json({ version: newerOffer, sha256: "a".repeat(64) })
          : new Response("#!/bin/sh"),
      ),
    );
  const runInstaller = vi.fn(async () => 0);
  const restartService = vi.fn(async () => ({ kind: "requested" as const }));
  const observeInstalled = vi.fn(async () => ({ code: 0, reason: "ready", version: to }) as const);
  const outcome = await autoUpdateOnce(
    {
      home,
      now: () => now,
      currentVersion: from,
      env: { BAOBOO_DL_BASE: "https://release.example.invalid" },
      inFlight: () => false,
      fetch,
      releaseKeys: [key.pub],
      runInstaller,
      restartService,
      observeInstalled,
      log: { info() {}, warn() {} },
    },
    force,
    { tooOld },
  );
  return { outcome, fetch, runInstaller, restartService, observeInstalled };
}

it("looks up the manifest on an urgent check after the startup guard removed the install", async () => {
  const { outcome, fetch, restartService } = await checkUpdate({
    pending: "startup cleared",
    phase: "requested",
    force: true,
    tooOld: true,
    elapsed: 2 * DAY,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(outcome).toBe("error");
  expect(restartService).not.toHaveBeenCalled();
});

it.each(pendingStates)(
  "handles a newer signed offer with an install that is %s",
  async (pending) => {
    const { outcome, runInstaller, restartService } = await checkUpdate({
      pending,
      phase: "requested",
      force: true,
      tooOld: true,
      elapsed: 2 * DAY,
      offer: true,
    });
    const canInstall = pending === "startup cleared" || pending === "missing";
    expect(outcome).toBe(
      canInstall ? "restart_requested" : pending === "matches" ? "ready" : "busy",
    );
    expect(runInstaller).toHaveBeenCalledTimes(canInstall ? 1 : 0);
    expect(restartService).toHaveBeenCalledTimes(canInstall ? 1 : 0);
  },
);

it.each(
  pendingStates.flatMap((pending) =>
    phases.flatMap((phase) =>
      [false, true].flatMap((force) =>
        [false, true].flatMap((tooOld) =>
          [0, DAY].map((elapsed) => ({ pending, phase, force, tooOld, elapsed })),
        ),
      ),
    ),
  ),
)(
  "reconciles $pending with phase=$phase, force=$force, tooOld=$tooOld, elapsed=$elapsed",
  async (options) => {
    const r = await checkUpdate(options);
    const matches = options.pending === "matches";
    const due = options.force || options.elapsed >= DAY;
    expect(r.outcome).toBe(matches ? "ready" : due ? "error" : "not_due");
    expect(r.fetch).toHaveBeenCalledTimes(!matches && due ? 1 : 0);
    expect(r.observeInstalled).toHaveBeenCalledTimes(matches ? 1 : 0);
    expect(r.runInstaller).not.toHaveBeenCalled();
    expect(r.restartService).not.toHaveBeenCalled();
  },
);

const heldReasons = {
  holder: true,
  draining: true,
  migration: true,
  restore: true,
  socket_failed: true,
  protocol: true,
  not_allowed: true,
  unverified: true,
} satisfies Record<Extract<ReadinessObservation, { code: 4 }>["reason"], true>;
const gateReasons = {
  damaged: true,
  newer: true,
  migrating: true,
  not_migrated: true,
  store_newer: true,
  restoring: true,
  no_backup: true,
} satisfies Record<GateReason, true>;
const records: ReadonlyArray<readonly [ReadinessObservation, string]> = [
  [READY, "0 ready 0.3.1 -"],
  [{ ...READY, version: "0.3.1-rc.1+fixture" }, "0 ready 0.3.1-rc.1+fixture -"],
  [NO_REPLY, "1 no_reply - -"],
  [OTHER, "2 other_version 0.2.9 -"],
  [STARTING, "3 starting - -"],
  [REFUSAL, "7 restoring - 2"],
  [INCONCLUSIVE, "8 inconclusive - -"],
  ...Object.keys(heldReasons).map(
    (reason) =>
      [{ code: 4, reason: reason as keyof typeof heldReasons }, `4 ${reason} - -`] as const,
  ),
  ...Object.keys(gateReasons).map((key) => {
    const reason = key as GateReason;
    return [
      { code: 7, reason, refusal: new GateRefusal(reason, "Human explanation") },
      `7 ${reason} - -`,
    ] as const;
  }),
];

it.each(
  (["readiness", "service"] as const).flatMap((channel) =>
    records.map(([observation, expected]) => ({ channel, observation, expected })),
  ),
)("preserves the $channel wire fields: $expected", ({ channel, observation, expected }) => {
  expect(readinessReport(observation, channel)).toBe(`baoboo-${channel}-v1 ${expected}`);
});

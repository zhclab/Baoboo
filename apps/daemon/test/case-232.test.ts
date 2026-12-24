// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HOST_RULES_DOMAIN,
  HOST_RULES_STATE_FILE,
  HostRulesStore,
  hostRulesWitnessFile,
} from "../src/session-bind/host-rules.js";
import {
  HOST_WATCH_FILE,
  HostWatchStore,
  hostWatchWitnessFile,
  signHostWatch,
} from "../src/session-bind/host-watch.js";
import { anchorRoot } from "../src/session-bind/roster-anchor.js";
import {
  approverPinFor,
  readApproverPin,
  writeApproverPin,
} from "../src/session-bind/approver-pin.js";
import { ledgerMarkFile, lineageFile } from "../src/team/supervisor-team.js";
import { uninstallCommand, type UninstallDeps } from "../src/commands/uninstall.js";

const T0 = new Date("2026-11-29T12:00:00.000Z");
const iso = (h: number): string => new Date(T0.getTime() + h * 3_600_000).toISOString();
function keypair(): { priv: crypto.KeyObject; pub: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return { priv: privateKey, pub: der.subarray(der.length - 32).toString("base64") };
}
const RELEASE = keypair();
const PIN = "p".repeat(43);
const WATCH = keypair();
const rules = (serial: number, remove: unknown[] = []) => {
  const payload = Buffer.from(
    JSON.stringify({
      format: "baoboo-host-rules/3",
      serial,
      issued_at: iso(0),
      expires_at: iso(24 * 30),
      entries: [],
      remove,
      kinds_add: [],
      lift: [],
      watch: "trusted",
    }),
    "utf8",
  ).toString("base64url");
  const sig = crypto
    .sign(null, Buffer.from(HOST_RULES_DOMAIN + payload, "utf8"), RELEASE.priv)
    .toString("base64url");
  return { payload, sig };
};
const watchFile = (serial: number) =>
  signHostWatch(
    {
      format: "baoboo-host-watch/1",
      serial,
      issued_at: iso(0),
      expires_at: iso(24 * 7),
      hold: [{ host: "claude-code", version: "2.1.400" }],
    } as unknown as Parameters<typeof signHostWatch>[0],
    WATCH.priv,
  );

const dirs: string[] = [];
const tmp = (p = "scratch-"): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const rulesStore = (data: string, witness?: string) =>
  new HostRulesStore(data, {
    publicKeys: [RELEASE.pub],
    platform: "darwin",
    ...(witness ? { witnessDir: witness } : {}),
  });
const watchStore = (data: string, witness?: string) =>
  new HostWatchStore(data, {
    publicKeys: [WATCH.pub],
    ...(witness ? { witnessDir: witness } : {}),
  });

describe("a lost state heals from the server's current list, never from an older one", () => {
  it("host rules: state gone, witness at S -> the server's S is accepted and the state is known again; S-1 stays refused", () => {
    const data = tmp();
    const witness = tmp();
    expect(
      rulesStore(data, witness).apply(rules(7, [{ host: "claude-code", version: "2.1.325" }]), T0)
        .ok,
    ).toBe(true);
    fs.rmSync(data, { recursive: true });
    fs.mkdirSync(data);
    const s = rulesStore(data, witness);
    expect(s.status(T0)).toEqual({ kind: "unknown" });
    expect(s.apply(rules(6), T0)).toEqual({ ok: false, reason: "rollback" });
    expect(s.apply(rules(7), T0)).toEqual({ ok: true });
    expect(s.status(T0)).toMatchObject({ kind: "in_force", serial: 7 });
    expect(s.removed()).toEqual(["2.1.325"]);
    expect(fs.existsSync(path.join(data, HOST_RULES_STATE_FILE))).toBe(true);
  });

  it("host rules, a live install: the same serial again is still refused while the state is known", () => {
    const data = tmp();
    const witness = tmp();
    const s = rulesStore(data, witness);
    expect(s.apply(rules(7), T0).ok).toBe(true);
    expect(s.apply(rules(7), T0)).toEqual({ ok: false, reason: "rollback" });
    expect(s.apply(rules(6), T0)).toEqual({ ok: false, reason: "rollback" });
  });

  it("host watch: state gone, witness at S -> the watch file at S is accepted and known again; S-1 stays refused", () => {
    const data = tmp();
    const witness = tmp();
    const r = rulesStore(data, witness);
    expect(r.apply(rules(1), T0).ok).toBe(true);
    expect(watchStore(data, witness).apply(watchFile(5), T0).ok).toBe(true);
    fs.rmSync(path.join(data, HOST_WATCH_FILE));
    const w = watchStore(data, witness);
    const st = () => w.state(T0, { lifts: [], trust: r.watchTrust() });
    expect(st().known).toBe(false);
    expect(w.apply(watchFile(4), T0)).toEqual({ ok: false, reason: "rollback" });
    expect(w.apply(watchFile(5), T0)).toEqual({ ok: true });
    expect(st()).toMatchObject({ known: true, fresh: true });
    expect(w.apply(watchFile(5), T0)).toEqual({ ok: false, reason: "rollback" });
  });
});

describe("uninstall --delete-keys removes every state-folder file keyed by the home it deletes", () => {
  const deps = (userHome: string): UninstallDeps => ({
    service: async () => "none",
    stopPid: () => true,
    identify: async () => ({ exe: "/x", startEpochMs: 0, command: "x" }),
    userHome,
    isTty: false,
  });

  it("host-rules, host-watch, team-ledger, team-lineage and the approval pins go; another home's stay", async () => {
    const root = anchorRoot({ env: {} });
    expect(root).toBeDefined();
    const userHome = tmp("scratch-user-");
    const home = tmp("scratch-home-");
    const other = tmp("scratch-other-");
    for (const h of [home, other]) {
      fs.writeFileSync(path.join(h, "config.yaml"), "agents: []\n");
      fs.mkdirSync(path.join(h, "agents", "d1"), { recursive: true });
      expect(rulesStore(h).apply(rules(3), T0).ok).toBe(true);
      expect(watchStore(h).apply(watchFile(2), T0).ok).toBe(true);
      for (const f of [ledgerMarkFile(h, {}), lineageFile(h, {})]) {
        fs.mkdirSync(path.dirname(f!), { recursive: true });
        fs.writeFileSync(f!, "x");
      }
      expect(writeApproverPin(approverPinFor(path.join(h, "agents", "d1")), PIN)).toBe(true);
    }
    const outside = (h: string): string[] => [
      hostRulesWitnessFile(h, root!),
      hostWatchWitnessFile(h, root!),
      ledgerMarkFile(h, {})!,
      lineageFile(h, {})!,
      approverPinFor(path.join(h, "agents", "d1")).places[1]!,
    ];
    for (const f of [...outside(home), ...outside(other)]) expect(fs.existsSync(f)).toBe(true);
    const said: string[] = [];
    expect(
      await uninstallCommand({
        home,
        deleteKeys: true,
        yes: true,
        deps: deps(userHome),
        out: (l) => said.push(l),
        env: {},
        execPath: "/usr/bin/node",
      }),
    ).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
    for (const f of outside(home)) expect(fs.existsSync(f), f).toBe(false);
    for (const f of outside(other)) expect(fs.existsSync(f), f).toBe(true);
    fs.mkdirSync(home);
    const s = rulesStore(home);
    expect(s.status(T0)).toEqual({ kind: "shipped" });
    expect(s.apply(rules(3), T0)).toEqual({ ok: true });
    expect(watchStore(home).apply(watchFile(2), T0)).toEqual({ ok: true });
    fs.mkdirSync(path.join(home, "agents", "d1"), { recursive: true });
    expect(readApproverPin(approverPinFor(path.join(home, "agents", "d1")))).toEqual({
      state: "unpinned",
    });
  });
});

describe("sweep: an AI's team-document counter goes with its other marks", () => {
  it("removeMarksOf removes team-anchor/<ai>.<key> for that AI only", async () => {
    const { removeMarksOf } = await import("../src/core/local-leftovers.js");
    const root = anchorRoot({ env: {} })!;
    const ai = `0193a5c2-7b1e-7000-8000-${String(process.pid).padStart(12, "0")}`;
    const other = `0193a5c2-7b1e-7000-9000-${String(process.pid).padStart(12, "0")}`;
    const dir = path.join(root, "team-anchor");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${ai}.0123456789abcdef`), "1");
    fs.writeFileSync(path.join(dir, `${other}.0123456789abcdef`), "1");
    expect(removeMarksOf(ai, { env: {} })).toEqual([]);
    expect(fs.existsSync(path.join(dir, `${ai}.0123456789abcdef`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `${other}.0123456789abcdef`))).toBe(true);
    fs.rmSync(path.join(dir, `${other}.0123456789abcdef`));
  });
});

describe("the default home's uninstall takes the state folder's team-anchor with it", () => {
  it("roster-hwm, policy-anchor and team-anchor go from <userHome>'s state folder when <userHome>/.baoboo is deleted", async () => {
    const { baobooHomeIn, stateFolder } = await import("../src/core/host-paths.js");
    const userHome = tmp("scratch-dflt-");
    const home = baobooHomeIn(userHome);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, "config.yaml"), "agents: []\n");
    const sf = stateFolder(userHome, process.platform, {});
    expect(sf.startsWith(userHome)).toBe(true);
    for (const f of ["roster-hwm", "policy-anchor", "team-anchor"]) {
      fs.mkdirSync(path.join(sf, f), { recursive: true });
      fs.writeFileSync(path.join(sf, f, "ai.0123456789abcdef"), "1");
    }
    expect(
      await uninstallCommand({
        home,
        deleteKeys: true,
        yes: true,
        deps: {
          service: async () => "none",
          stopPid: () => true,
          identify: async () => ({ exe: "/x", startEpochMs: 0, command: "x" }),
          userHome,
          isTty: false,
        },
        out: () => undefined,
        env: {},
        execPath: "/usr/bin/node",
      }),
    ).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
    for (const f of ["roster-hwm", "policy-anchor", "team-anchor"])
      expect(fs.existsSync(path.join(sf, f)), f).toBe(false);
  });
});

describe("the lineage db's side files go, and a file that cannot be deleted is said", () => {
  const deps = (userHome: string): UninstallDeps => ({
    service: async () => "none",
    stopPid: () => true,
    identify: async () => ({ exe: "/x", startEpochMs: 0, command: "x" }),
    userHome,
    isTty: false,
  });
  const uninstall = (home: string, userHome: string, said: string[]) =>
    uninstallCommand({
      home,
      deleteKeys: true,
      yes: true,
      deps: deps(userHome),
      out: (l) => said.push(l),
      env: {},
      execPath: "/usr/bin/node",
    });

  it("team-lineage <id>.db-wal, -shm and -journal go with the db; nothing is said when all went", async () => {
    const home = tmp("scratch-side-");
    fs.writeFileSync(path.join(home, "config.yaml"), "agents: []\n");
    const db = lineageFile(home, {})!;
    const side = ["", "-wal", "-shm", "-journal"].map((s) => db + s);
    fs.mkdirSync(path.dirname(db), { recursive: true });
    for (const f of side) fs.writeFileSync(f, "x");
    const said: string[] = [];
    expect(await uninstall(home, tmp("scratch-user-"), said)).toBe(0);
    for (const f of side) expect(fs.existsSync(f), f).toBe(false);
    expect(said.join("\n")).not.toContain("could not be deleted");
  });

  it("a state-folder file that cannot be deleted is named, with what to do", async () => {
    const home = tmp("scratch-stuck-");
    fs.writeFileSync(path.join(home, "config.yaml"), "agents: []\n");
    const stuck = lineageFile(home, {})! + "-wal";
    fs.mkdirSync(path.join(stuck, "x"), { recursive: true });
    try {
      const said: string[] = [];
      await uninstall(home, tmp("scratch-user-"), said);
      const text = said.join("\n");
      expect(text).toContain(
        `Some of Baoboo's files outside ${home} could not be deleted. Delete them yourself before you install Baoboo again:`,
      );
      expect(text).toContain(stuck);
    } finally {
      fs.rmSync(stuck, { recursive: true, force: true });
    }
  });
});

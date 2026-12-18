// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HOST_MEASURED_DOMAIN,
  MEASURED_RULES,
  signHostMeasured,
  verifyHostMeasured,
  type MeasuredBodyJson,
} from "@baoboo/protocol/host-measured";
import {
  measureKeysOf,
  pinnedMeasureKeys,
  pinnedReleaseKeys,
  pinnedWatchKeys,
} from "../src/core/release-sig.js";
import { fetchHostMeasuredOnce } from "../src/core/host-rules-update.js";
import { homeStateFiles } from "../src/core/local-leftovers.js";
import {
  FORMAT_RULES,
  HOST_RULES_DOMAIN,
  HostRulesStore,
  builtinHostRules,
  claudeVersionMeasured,
  hostVersionVerdict,
  levelVerdict,
  type HostRules,
} from "../src/session-bind/host-rules.js";
import {
  HOST_MEASURED_FILE,
  HostMeasuredStore,
  hostMeasuredWitnessFile,
} from "../src/session-bind/host-measured.js";
import { HostWatchStore, signHostWatch } from "../src/session-bind/host-watch.js";
import { anchorRoot } from "../src/session-bind/roster-anchor.js";
import { SHIPPED_GRACE_MS } from "../src/core/buildflags.js";
import { revocationsOf } from "../src/tasks/host-facts.js";
import { localAskEligibility } from "../src/tasks/preflight/checks.js";

const T0 = new Date("2026-12-10T12:00:00.000Z");
const at = (hours: number): Date => new Date(T0.getTime() + hours * 3_600_000);
const iso = (hours: number): string => at(hours).toISOString();

function keypair(): { priv: crypto.KeyObject; pub: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return { priv: privateKey, pub: der.subarray(der.length - 32).toString("base64") };
}
const RELEASE = keypair();
const WATCH = keypair();
const MEASURE = keypair();
const OTHER = keypair();

const NEW = "2.1.400";
const NEW2 = "2.1.401";
const hex = (c: string): string => c.repeat(64);
const INTEGRITY = "sha512-" + Buffer.alloc(64, 7).toString("base64");
const entry = (version: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({
  platform: "darwin",
  host: "claude-code",
  version,
  rules: [...MEASURED_RULES],
  levels: ["ask"],
  integrity: INTEGRITY,
  evidence: { "result.json": hex("a"), "ask-tmp.json": hex("b"), "ask-home.json": hex("c") },
  ...o,
});
const body = (
  serial: number,
  entries: Array<Record<string, unknown>>,
  issued = 0,
  hours = 24 * 7,
  o: Record<string, unknown> = {},
): Record<string, unknown> => ({
  format: "baoboo-host-measured/1",
  serial,
  issued_at: iso(issued),
  expires_at: iso(issued + hours),
  entries,
  ...o,
});
const sign = (b: Record<string, unknown>, key = MEASURE.priv) =>
  signHostMeasured(b as unknown as MeasuredBodyJson, key);
const signAs = (b: Record<string, unknown>, domain: string, key = MEASURE.priv) => {
  const payload = Buffer.from(JSON.stringify(b), "utf8").toString("base64url");
  const sig = crypto.sign(null, Buffer.from(domain + payload, "utf8"), key).toString("base64url");
  return { payload, sig };
};
const signRules = (b: Record<string, unknown>) => signAs(b, HOST_RULES_DOMAIN, RELEASE.priv);
const v3 = (
  serial: number,
  o: Record<string, unknown> = {},
  issued = 0,
): Record<string, unknown> => ({
  format: "baoboo-host-rules/3",
  serial,
  issued_at: iso(issued),
  expires_at: iso(issued + 24 * 30),
  entries: [],
  remove: [],
  kinds_add: [],
  lift: [],
  watch: "trusted",
  ...o,
});
const CC = (version: string) => ({ host: "claude-code", version });
const watchFile = (serial: number, hold: Array<{ host: string; version: string }>, issued = 0) =>
  signHostWatch(
    {
      format: "baoboo-host-watch/1",
      serial,
      issued_at: iso(issued),
      expires_at: iso(issued + 24 * 7),
      hold,
    } as unknown as Parameters<typeof signHostWatch>[0],
    WATCH.priv,
  );

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "host-measured-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function world(platform = "darwin") {
  const data = tmp();
  const witness = tmp();
  const keys = { witnessDir: witness };
  const rules = new HostRulesStore(data, {
    publicKeys: [RELEASE.pub],
    measureKeys: [MEASURE.pub],
    watchKeys: [WATCH.pub],
    platform,
    ...keys,
  });
  const watch = new HostWatchStore(data, { publicKeys: [WATCH.pub], ...keys });
  const measured = new HostMeasuredStore(data, { publicKeys: [MEASURE.pub], ...keys });
  const table = (now: Date): HostRules => rules.current(now);
  const listed = (now: Date, v: string): boolean => {
    const t = table(now);
    return claudeVersionMeasured(t, v) && levelVerdict(t, "claude-code", "ask", v) === "listed";
  };
  return { data, witness, rules, watch, measured, table, listed };
}

describe("verifyHostMeasured: refused whole", () => {
  const check = (env: unknown, now = at(1), min = 0) =>
    verifyHostMeasured(env, { publicKeys: [MEASURE.pub], now, minSerialExclusive: min });

  it("accepts a well-formed file signed by a measure key", () => {
    const r = check(sign(body(1, [entry(NEW), entry(NEW, { platform: "linux" })])));
    expect(r.ok && r.body.entries.map((e) => `${e.platform}/${e.version}`)).toEqual([
      `darwin/${NEW}`,
      `linux/${NEW}`,
    ]);
  });

  it("forged: another key, the release key, the watch key, another domain, a changed payload", () => {
    const b = body(1, [entry(NEW)]);
    expect(check(sign(b, OTHER.priv))).toEqual({ ok: false, reason: "bad_signature" });
    expect(check(sign(b, RELEASE.priv))).toEqual({ ok: false, reason: "bad_signature" });
    expect(check(sign(b, WATCH.priv))).toEqual({ ok: false, reason: "bad_signature" });
    expect(check(signAs(b, HOST_RULES_DOMAIN))).toEqual({ ok: false, reason: "bad_signature" });
    expect(check(signAs(b, "baoboo.host_watch.v1\n"))).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    const good = sign(b);
    const other = sign(body(2, [entry(NEW2)]));
    expect(check({ payload: other.payload, sig: good.sig })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    for (const bad of [null, "x", { payload: good.payload }, { payload: 1, sig: good.sig }])
      expect(check(bad)).toEqual({ ok: false, reason: "bad_envelope" });
    expect(
      verifyHostMeasured(sign(b), { publicKeys: [], now: at(1), minSerialExclusive: 0 }),
    ).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("widened: remove, lift, kinds_add, watch, a note, Codex, an extra row field", () => {
    for (const extra of [
      { remove: [CC(NEW)] },
      { lift: [CC(NEW)] },
      { kinds_add: [{ name: "x", role: "context", versions: [NEW] }] },
      { watch: "revoked" },
      { note: "hi" },
    ])
      expect(check(sign(body(1, [entry(NEW)], 0, 24, extra)))).toEqual({
        ok: false,
        reason: "schema",
      });
    for (const e of [
      entry(NEW, { host: "codex" }),
      entry(NEW, { note: "x" }),
      entry(NEW, { platform: "win32" }),
      entry("2.1"),
      entry(NEW, { version: "2.1.400-beta" }),
    ])
      expect(check(sign(body(1, [e])))).toEqual({ ok: false, reason: "schema" });
    expect(check(sign(body(1, [entry(NEW2), entry(NEW, { host: "codex" })])))).toEqual({
      ok: false,
      reason: "schema",
    });
    expect(check(sign(body(1, [entry(NEW), entry(NEW)])))).toEqual({ ok: false, reason: "schema" });
    expect(check(sign({ ...body(1, [entry(NEW)]), format: "baoboo-host-rules/3" }))).toEqual({
      ok: false,
      reason: "schema",
    });
  });

  it("partial-rules: every format rule, each once, nothing else", () => {
    for (const rules of [
      ["registry", "transcript"],
      ["stream"],
      [],
      ["registry", "transcript", "stream", "stream"],
      ["registry", "transcript", "stream", "other"],
      "registry",
    ])
      expect(check(sign(body(1, [entry(NEW, { rules })])))).toEqual({
        ok: false,
        reason: "schema",
      });
    expect(
      check(sign(body(1, [entry(NEW, { rules: ["stream", "registry", "transcript"] })]))).ok,
    ).toBe(true);
  });

  it("level-codrive: Ask only; never co-drive or sandbox, never an empty list", () => {
    for (const levels of [
      ["codrive"],
      ["ask", "codrive"],
      ["sandbox"],
      ["ask", "sandbox"],
      [],
      ["ask", "ask"],
    ])
      expect(check(sign(body(1, [entry(NEW, { levels })])))).toEqual({
        ok: false,
        reason: "schema",
      });
  });

  it("kinds: a kind can only come from the release key", () => {
    expect(
      check(sign(body(1, [entry(NEW, { kinds: [{ name: "x", role: "trailing" }] })]))),
    ).toEqual({ ok: false, reason: "schema" });
    expect(check(sign(body(1, [entry(NEW)], 0, 24, { kinds_add: [] })))).toEqual({
      ok: false,
      reason: "schema",
    });
  });

  it("integrity and evidence: sha512 integrity, the sha256 of the three evidence files", () => {
    for (const o of [
      { integrity: "sha1-abc" },
      { integrity: INTEGRITY.slice(0, -3) },
      { evidence: { "result.json": hex("a"), "ask-tmp.json": hex("b") } },
      { evidence: { "result.json": hex("a"), "ask-tmp.json": hex("b"), "ask-home.json": "nope" } },
      {
        evidence: {
          "result.json": hex("a"),
          "ask-tmp.json": hex("b"),
          "ask-home.json": hex("c"),
          "extra.json": hex("d"),
        },
      },
      { evidence: [hex("a"), hex("b"), hex("c")] },
    ])
      expect(check(sign(body(1, [entry(NEW, o)])))).toEqual({ ok: false, reason: "schema" });
  });

  it("expiry: a lifetime above 14 days is refused; a lapsed or future file is refused", () => {
    expect(check(sign(body(1, [entry(NEW)], 0, 24 * 14))).ok).toBe(true);
    expect(check(sign(body(1, [entry(NEW)], 0, 24 * 14 + 1)))).toEqual({
      ok: false,
      reason: "schema",
    });
    expect(check(sign(body(1, [entry(NEW)], 0, 0)))).toEqual({ ok: false, reason: "schema" });
    expect(check(sign(body(1, [entry(NEW)], 0, 24)), at(25))).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(check(sign(body(1, [entry(NEW)], 5, 24)), at(1))).toEqual({
      ok: false,
      reason: "not_yet_valid",
    });
  });

  it("rollback: a serial at or below the mark is refused", () => {
    expect(check(sign(body(3, [entry(NEW)])), at(1), 3)).toEqual({ ok: false, reason: "rollback" });
    expect(check(sign(body(2, [entry(NEW)])), at(1), 3)).toEqual({ ok: false, reason: "rollback" });
    expect(check(sign(body(4, [entry(NEW)])), at(1), 3).ok).toBe(true);
  });

  it("the measured rules are exactly the daemon's format rules", () => {
    expect([...MEASURED_RULES].sort()).toEqual([...FORMAT_RULES].sort());
    expect(HOST_MEASURED_DOMAIN).not.toBe(HOST_RULES_DOMAIN);
  });
});

describe("the table: measured rows only add", () => {
  it("adds Claude Code, Ask and the three rules on its own platform, nothing else", () => {
    const w = world();
    const before = w.table(at(1));
    expect(
      w.measured.apply(sign(body(1, [entry(NEW), entry(NEW2, { platform: "linux" })])), at(1)),
    ).toEqual({
      ok: true,
    });
    const t = w.table(at(2));
    expect(w.listed(at(2), NEW)).toBe(true);
    expect(claudeVersionMeasured(t, NEW2)).toBe(false);
    expect(levelVerdict(t, "claude-code", "codrive", NEW)).toBe("unchecked");
    expect(levelVerdict(t, "claude-code", "sandbox", NEW)).toBe("unchecked");
    for (const r of FORMAT_RULES) expect(hostVersionVerdict(t, "codex", r, NEW)).toBe("unchecked");
    expect(t.kinds?.[NEW]).toBeUndefined();
    for (const r of FORMAT_RULES)
      for (const v of before.hosts["claude-code"][r])
        expect(t.hosts["claude-code"][r]).toContain(v);
    expect(t.serial).toBe(before.serial);
    const lx = world("linux");
    lx.measured.apply(sign(body(1, [entry(NEW), entry(NEW2, { platform: "linux" })])), at(1));
    expect(lx.listed(at(2), NEW2)).toBe(true);
    expect(claudeVersionMeasured(lx.table(at(2)), NEW)).toBe(false);
  });

  it("the store refuses what the verifier refuses and keeps nothing of it", () => {
    const w = world();
    expect(w.measured.apply(sign(body(1, [entry(NEW)]), RELEASE.priv), at(1))).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    expect(w.measured.apply(sign(body(1, [entry(NEW, { levels: ["codrive"] })])), at(1))).toEqual({
      ok: false,
      reason: "schema",
    });
    expect(fs.existsSync(path.join(w.data, HOST_MEASURED_FILE))).toBe(false);
    expect(w.listed(at(2), NEW)).toBe(false);
  });

  it("no measure key: no file counts, even one a store with a key accepted", () => {
    const w = world();
    w.measured.apply(sign(body(1, [entry(NEW)])), at(1));
    const noKey = new HostRulesStore(w.data, {
      publicKeys: [RELEASE.pub],
      measureKeys: [],
      watchKeys: [WATCH.pub],
      platform: "darwin",
      witnessDir: w.witness,
    });
    expect(claudeVersionMeasured(noKey.current(at(2)), NEW)).toBe(false);
  });

  it("removed-wins: a release-key removal beats a measured row, before or after it, for ever", () => {
    const w = world();
    expect(w.rules.apply(signRules(v3(1, { remove: [CC(NEW)] })), at(0))).toEqual({ ok: true });
    w.measured.apply(sign(body(1, [entry(NEW), entry(NEW2)])), at(1));
    expect(w.listed(at(2), NEW)).toBe(false);
    expect(w.listed(at(2), NEW2)).toBe(true);
    expect(w.rules.apply(signRules(v3(2, { remove: [CC(NEW2)] }, 2)), at(2))).toEqual({ ok: true });
    expect(w.listed(at(3), NEW2)).toBe(false);
    expect(w.measured.apply(sign(body(2, [entry(NEW), entry(NEW2)], 3)), at(3))).toEqual({
      ok: true,
    });
    expect(w.rules.apply(signRules(v3(3, {}, 4)), at(4))).toEqual({ ok: true });
    expect(w.listed(at(5), NEW)).toBe(false);
    expect(w.listed(at(5), NEW2)).toBe(false);
  });

  it("hold-wins: a watch hold beats a measured row until a rules lift; a revoked watch key holds nothing", () => {
    const w = world();
    w.measured.apply(sign(body(1, [entry(NEW), entry(NEW2)])), at(0));
    expect(w.watch.apply(watchFile(1, [CC(NEW)], 1), at(1))).toEqual({ ok: true });
    expect(w.listed(at(2), NEW)).toBe(false);
    expect(w.listed(at(2), NEW2)).toBe(true);
    w.measured.apply(sign(body(2, [entry(NEW), entry(NEW2)], 2)), at(2));
    expect(w.listed(at(3), NEW)).toBe(false);
    expect(w.rules.apply(signRules(v3(1, { lift: [CC(NEW)] }, 3)), at(3))).toEqual({ ok: true });
    expect(w.listed(at(4), NEW)).toBe(true);
    w.watch.apply(watchFile(2, [CC(NEW2)], 5), at(5));
    expect(w.listed(at(6), NEW2)).toBe(false);
    expect(w.rules.apply(signRules(v3(2, { watch: "revoked" }, 6)), at(6))).toEqual({ ok: true });
    expect(w.listed(at(7), NEW2)).toBe(true);
  });

  it("expiry: rows lapse with their file", () => {
    const w = world();
    w.measured.apply(sign(body(1, [entry(NEW)], 0, 24)), at(0));
    expect(w.listed(at(23), NEW)).toBe(true);
    expect(w.listed(at(25), NEW)).toBe(false);
    expect(w.measured.apply(sign(body(2, [entry(NEW)], 0, 24 * 15)), at(1))).toEqual({
      ok: false,
      reason: "schema",
    });
  });

  it("rollback: an older serial is refused; a data-folder file put back older keeps the newer file's rows", () => {
    const w = world();
    const file = path.join(w.data, HOST_MEASURED_FILE);
    w.measured.apply(sign(body(1, [entry(NEW), entry(NEW2)])), at(0));
    const old = fs.readFileSync(file, "utf8");
    expect(w.measured.apply(sign(body(2, [entry(NEW)], 1)), at(1))).toEqual({ ok: true });
    expect(w.measured.apply(sign(body(1, [entry(NEW), entry(NEW2)])), at(2))).toEqual({
      ok: false,
      reason: "rollback",
    });
    fs.writeFileSync(file, old);
    expect(w.measured.highWater()).toBe(2);
    expect(w.listed(at(3), NEW)).toBe(true);
    expect(w.listed(at(3), NEW2)).toBe(false);
    const wf = hostMeasuredWitnessFile(w.data, w.witness);
    const mark = JSON.parse(fs.readFileSync(wf, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(wf, JSON.stringify({ v: 1, highWater: mark.highWater }));
    expect(w.listed(at(3), NEW)).toBe(false);
    expect(w.listed(at(3), NEW2)).toBe(false);
  });

  it("a state that cannot be trusted adds nothing: measured, rules or watch", () => {
    const damaged = (f: string) => fs.writeFileSync(f, "{broken");
    const fresh = () => {
      const w = world();
      w.measured.apply(sign(body(1, [entry(NEW)])), at(0));
      w.rules.apply(signRules(v3(1)), at(0));
      w.watch.apply(watchFile(1, []), at(0));
      expect(w.listed(at(1), NEW)).toBe(true);
      return w;
    };
    let w = fresh();
    damaged(path.join(w.data, HOST_MEASURED_FILE));
    expect(w.listed(at(1), NEW)).toBe(false);
    w = fresh();
    fs.rmSync(path.join(w.data, HOST_MEASURED_FILE));
    expect(w.listed(at(1), NEW)).toBe(false);
    expect(w.measured.apply(sign(body(2, [entry(NEW)], 1)), at(1))).toEqual({ ok: true });
    expect(w.listed(at(2), NEW)).toBe(true);
    for (const name of ["host-rules-state.json", "host-watch.json"]) {
      w = fresh();
      damaged(path.join(w.data, name));
      expect([name, w.listed(at(1), NEW)]).toEqual([name, false]);
    }
    w = fresh();
    w.rules.apply(signRules(v3(2, { remove: [CC(NEW)] }, 1)), at(1));
    damaged(path.join(w.data, "host-rules.json"));
    expect(w.listed(at(2), NEW)).toBe(false);
  });

  it("a rules file expired 70 days: a fresh measured file adds nothing; the answer is revocations_unknown", () => {
    const w = world();
    expect(w.rules.apply(signRules(v3(1)), at(0))).toEqual({ ok: true });
    const now = at(24 * 100);
    const issued = 24 * 100 - 1;
    expect(w.measured.apply(sign(body(1, [entry(NEW)], issued)), now)).toEqual({ ok: true });
    expect(w.rules.status(now).kind).toBe("expired");
    expect(w.listed(now, NEW)).toBe(false);
    const rev = revocationsOf(w.rules, now, w.watch, { builtAt: undefined, release: false });
    expect(rev.known).toBe(false);
    expect(localAskEligibility(w.table(now), NEW, rev)).toBe("revocations_unknown");
    expect(w.rules.apply(signRules(v3(2, {}, issued)), now)).toEqual({ ok: true });
    expect(w.listed(now, NEW)).toBe(true);
    expect(
      localAskEligibility(
        w.table(now),
        NEW,
        revocationsOf(w.rules, now, w.watch, { builtAt: undefined, release: false }),
      ),
    ).toBe("measured");
  });

  it("an expired rules file counts only within 7 days and only with a fresh watch file, as the local route", () => {
    const expiredAt = 24 * 30;
    const w = world();
    w.rules.apply(signRules(v3(1)), at(0));
    w.measured.apply(sign(body(1, [entry(NEW)], expiredAt + 1, 24 * 14)), at(expiredAt + 1));
    expect(w.listed(at(expiredAt + 24), NEW)).toBe(false);
    expect(w.watch.apply(watchFile(1, [], expiredAt + 2), at(expiredAt + 2))).toEqual({ ok: true });
    expect(w.listed(at(expiredAt + 24), NEW)).toBe(true);
    expect(w.listed(at(expiredAt + 24 * 7), NEW)).toBe(true);
    expect(w.watch.apply(watchFile(2, [], expiredAt + 24 * 7), at(expiredAt + 24 * 7))).toEqual({
      ok: true,
    });
    expect(w.listed(at(expiredAt + 24 * 7 + 1), NEW)).toBe(false);
  });

  it("no rules file ever received counts only within the build's grace (SHIPPED_GRACE_MS)", () => {
    const store = (
      build: { builtAt: number | undefined; release: boolean },
      data: string,
      witness: string,
    ) =>
      new HostRulesStore(data, {
        publicKeys: [RELEASE.pub],
        measureKeys: [MEASURE.pub],
        watchKeys: [WATCH.pub],
        platform: "darwin",
        witnessDir: witness,
        build,
      });
    const w = world();
    w.measured.apply(sign(body(1, [entry(NEW)])), at(0));
    const measuredAt = (s: HostRulesStore, now: Date) => claudeVersionMeasured(s.current(now), NEW);
    const built = at(-24).getTime();
    expect(measuredAt(store({ builtAt: built, release: true }, w.data, w.witness), at(1))).toBe(
      true,
    );
    const late = new Date(built + SHIPPED_GRACE_MS + 3_600_000);
    w.measured.apply(
      sign(body(2, [entry(NEW)], (late.getTime() - T0.getTime()) / 3_600_000 - 1)),
      late,
    );
    expect(measuredAt(store({ builtAt: built, release: true }, w.data, w.witness), late)).toBe(
      false,
    );
    expect(measuredAt(store({ builtAt: undefined, release: true }, w.data, w.witness), late)).toBe(
      false,
    );
    expect(measuredAt(store({ builtAt: undefined, release: false }, w.data, w.witness), late)).toBe(
      true,
    );
  });

  it("a measured add keeps the release file's kinds; a measured file above its own mark counts for nothing", () => {
    const w = world();
    const listedV = builtinHostRules("darwin").hosts["claude-code"].registry[0]!;
    const kinds = [{ name: "test-trailing-kind", role: "trailing", versions: [listedV] }];
    expect(w.rules.apply(signRules(v3(1, { kinds_add: kinds })), at(0))).toEqual({ ok: true });
    const before = w.table(at(1)).kinds;
    expect(before?.[listedV]).toBeDefined();
    w.measured.apply(sign(body(1, [entry(NEW)])), at(0));
    expect(w.listed(at(1), NEW)).toBe(true);
    expect(w.table(at(1)).kinds).toEqual(before);
    const file = path.join(w.data, HOST_MEASURED_FILE);
    const wf = hostMeasuredWitnessFile(w.data, w.witness);
    const latest = sign(body(5, [entry(NEW2)], 1));
    for (const f of [file, wf]) fs.writeFileSync(f, JSON.stringify({ v: 1, highWater: 1, latest }));
    expect(w.listed(at(2), NEW2)).toBe(false);
  });
});

describe("the fetch, the keys, the leftovers", () => {
  it("no measure key pinned: off, and no request is made", async () => {
    let calls = 0;
    const store = new HostMeasuredStore(tmp(), { publicKeys: [], witnessDir: null });
    const r = await fetchHostMeasuredOnce({
      home: tmp(),
      server: () => "https://example.test",
      measuredStore: store,
      fetch: (async () => {
        calls++;
        return new Response("{}");
      }) as unknown as typeof fetch,
    });
    expect(r).toEqual({ kind: "off" });
    expect(calls).toBe(0);
  });

  it("applies a signed file once, then says unchanged; 404 is none; refuses what does not verify or is too big", async () => {
    const data = tmp();
    const store = new HostMeasuredStore(data, { publicKeys: [MEASURE.pub], witnessDir: tmp() });
    const urls: string[] = [];
    const env = JSON.stringify(sign(body(3, [entry(NEW)])));
    const d = (status: number, text: string) => ({
      home: data,
      server: () => "https://example.test",
      measuredStore: store,
      now: () => at(1),
      fetch: (async (u: URL | string, init?: RequestInit) => {
        urls.push(String(u));
        expect(init?.redirect).toBe("error");
        return new Response(text, { status });
      }) as unknown as typeof fetch,
    });
    expect(await fetchHostMeasuredOnce(d(200, env))).toEqual({ kind: "applied", serial: 3 });
    expect(urls[0]).toBe("https://example.test/v1/host-measured");
    expect(await fetchHostMeasuredOnce(d(200, env))).toEqual({ kind: "unchanged" });
    expect(await fetchHostMeasuredOnce(d(404, ""))).toEqual({ kind: "none" });
    expect(await fetchHostMeasuredOnce(d(200, "{nope"))).toEqual({
      kind: "refused",
      reason: "not_json",
    });
    expect(
      await fetchHostMeasuredOnce(d(200, JSON.stringify(sign(body(4, [entry(NEW)]), OTHER.priv)))),
    ).toEqual({ kind: "refused", reason: "bad_signature" });
    expect(
      await fetchHostMeasuredOnce(d(200, JSON.stringify(sign(body(2, [entry(NEW)]))))),
    ).toEqual({ kind: "refused", reason: "rollback" });
    expect(await fetchHostMeasuredOnce(d(200, "x".repeat(70_000)))).toEqual({
      kind: "refused",
      reason: "too_big",
    });
    expect(store.highWater()).toBe(3);
  });

  it("measure keys are never release or watch keys (byte-wise), and none are pinned in this build yet", () => {
    const rel = RELEASE.pub;
    const urlSafe = WATCH.pub.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(measureKeysOf([MEASURE.pub, rel, urlSafe], new Set([rel]), [WATCH.pub])).toEqual([
      MEASURE.pub,
    ]);
    expect(measureKeysOf("nope", new Set(), [])).toEqual([]);
    const pinned = pinnedMeasureKeys();
    for (const k of pinned) {
      expect(pinnedReleaseKeys()).not.toContain(k);
      expect(pinnedWatchKeys()).not.toContain(k);
    }
    expect(pinned).toEqual([]);
  });

  it("uninstall's sweep names the measured witness", () => {
    const h = tmp();
    expect(homeStateFiles(h)).toContain(hostMeasuredWitnessFile(h, anchorRoot()!));
  });
});

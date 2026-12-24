// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  Controller,
  parseRequest,
  type ControlDeps,
  type EngineLike,
  type EventMsg,
} from "../sidecar/control.js";

function fakeEngine(state: string): EngineLike & { set(s: string): void } {
  const subs: Array<(s: string) => void> = [];
  const e = {
    realtime: {
      state,
      on(_ev: "state", fn: (s: string) => void) {
        subs.push(fn);
      },
    },
    set(s: string) {
      e.realtime.state = s;
      subs.forEach((f) => f(s));
    },
  };
  return e;
}

const OWNER = "0193a5c2-7b1e-7000-8000-00000000a001";
const STRANGER = "0193a5c2-7b1e-7000-8000-00000000c666";

function setup(
  agentCount = 1,
  o: {
    owner?: string;
    ownerFails?: boolean;
    slowPair?: Promise<void>;
    firstPair?: Promise<void>;
    serverRefuses?: boolean;
    forgetFails?: string;
    order?: string[];
  } = {},
) {
  const pairCalls: Array<{ token: string; expectOwner: string }> = [];
  let paused = false;
  const forgotten: string[] = [];
  let runs = 0;
  let stops = 0;
  const engine = fakeEngine("connecting");
  const agents = Array.from({ length: agentCount }, (_, i) => ({
    handle: `h${i}`,
    actor_id: `a${i}`,
    device_id: `d${i}`,
    driver: "claude-code",
  }));
  const events: EventMsg[] = [];
  const deps: ControlDeps = {
    version: "9.9.9",
    home: "/tmp/x",
    loadConfig: () => ({ server: "https://api.test", agents }),
    startRun: () => {
      runs++;
      return { engines: agentCount ? [engine] : [], stop: () => void stops++ };
    },
    pair: async (p) => {
      pairCalls.push({ token: p.token, expectOwner: p.expectOwner });
      if (o.serverRefuses) throw Object.assign(new Error("other account"), { code: "not_your_ai" });
      p.out("Fingerprint: aa");
      if (pairCalls.length === 1) await o.firstPair;
      await o.slowPair;
      agents.push({ handle: "new", actor_id: "an", device_id: "dn", driver: "claude-code" });
      return { handle: "new", actorId: "an", deviceId: "dn", fingerprint: "aa" };
    },
    pairOwner: async () => {
      if (o.ownerFails) throw new Error("offline");
      return o.owner ?? OWNER;
    },
    forgetAgent: async (r) => {
      await Promise.resolve();
      o.order?.push("forgot");
      forgotten.push(r.deviceId);
      agents.splice(
        agents.findIndex((a) => a.device_id === r.deviceId),
        1,
      );
      if (o.forgetFails) throw new Error(o.forgetFails);
    },
    readPaused: () => paused,
    writePaused: (p) => void (paused = p),
    formatId: (h) => `BB ${h}`,
  };
  const ctl = new Controller(deps, (e) => events.push(e));
  return { ctl, engine, events, forgotten, agents, pairCalls, counts: () => ({ runs, stops }) };
}

describe("Controller", () => {
  it("reports connecting, then online, per agent", () => {
    const { ctl, engine } = setup();
    ctl.start();
    expect(ctl.status().state).toBe("offline");
    expect(ctl.status().agents[0]).toMatchObject({ id: "BB h0", state: "connecting" });
    engine.set("online");
    expect(ctl.status()).toMatchObject({
      state: "online",
      version: "9.9.9",
      server: "https://api.test",
    });
    expect(ctl.status().agents[0]?.state).toBe("online");
  });

  it("accepts null args (what the Tauri shell sends) for argument-less commands", async () => {
    const { ctl } = setup();
    expect(await ctl.handle({ id: 1, cmd: "status", args: null })).toMatchObject({ ok: true });
    expect(await ctl.handle({ id: 2, cmd: "list_agents", args: null })).toMatchObject({ ok: true });
  });

  it("is unpaired with no agents", () => {
    const { ctl } = setup(0);
    expect(ctl.status().state).toBe("unpaired");
  });

  it("pause stops the run loop, persists, and emits a status event; resume restarts", async () => {
    const { ctl, events, counts } = setup();
    ctl.start();
    const p = await ctl.handle({ id: 1, cmd: "pause" });
    expect(p).toMatchObject({ ok: true, data: { state: "paused", paused: true } });
    expect(counts()).toEqual({ runs: 1, stops: 1 });
    expect(events.at(-1)).toMatchObject({ event: "status" });
    const r = await ctl.handle({ id: 2, cmd: "resume" });
    expect(r).toMatchObject({ ok: true, data: { paused: false } });
    expect(counts().runs).toBe(2);
  });

  it("does not start while paused", () => {
    const { ctl, counts } = setup();
    void ctl.handle({ id: 1, cmd: "pause" });
    ctl.start();
    expect(counts().runs).toBe(0);
  });

  it("pairing forwards progress, restarts the run loop and returns the new handle", async () => {
    const { ctl, events, counts } = setup();
    ctl.start();
    const res = await ctl.handle({
      id: 3,
      cmd: "pair",
      args: { token: " tok ", name: "Mac", expect_owner: OWNER },
    });
    expect(res).toEqual({ id: 3, ok: true, data: { handle: "BB new", fingerprint: "aa" } });
    expect(events.some((e) => e.event === "pair_progress")).toBe(true);
    expect(counts()).toEqual({ runs: 2, stops: 1 });
  });

  it("a mock owner refusal releases the running attempt before a fresh one starts", async () => {
    let refuse!: (error: Error) => void;
    const firstPair = new Promise<void>((_resolve, reject) => (refuse = reject));
    const { ctl, events, pairCalls } = setup(0, { firstPair });
    const waiting = ctl.handle({
      id: 1,
      cmd: "pair",
      args: { token: "first", expect_owner: OWNER },
    });
    expect(events.some((e) => e.event === "pair_progress")).toBe(true);
    expect(
      await ctl.handle({ id: 2, cmd: "pair", args: { token: "next", expect_owner: OWNER } }),
    ).toMatchObject({ ok: false, error: { code: "busy" } });
    refuse(Object.assign(new Error("fixture owner declined"), { code: "device_revoked" }));
    expect(await waiting).toMatchObject({
      ok: false,
      error: { code: "failed", message: "fixture owner declined" },
    });
    expect(await ctl.handle({ id: 3, cmd: "pair_cancel", args: null })).toMatchObject({
      ok: true,
      data: { cancelled: false },
    });
    expect(
      await ctl.handle({ id: 4, cmd: "pair", args: { token: "next", expect_owner: OWNER } }),
    ).toMatchObject({ ok: true });
    expect(pairCalls.map(({ token }) => token)).toEqual(["first", "next"]);
  });

  describe("a page cannot pair someone else's AI onto this computer", () => {
    const args = { token: "tok", expect_owner: OWNER };
    it("a pairing that does not name the signed-in account is refused before anything happens", async () => {
      const { ctl, counts } = setup();
      expect(await ctl.handle({ id: 1, cmd: "pair", args: { token: "tok" } })).toMatchObject({
        ok: false,
        error: { code: "invalid_args" },
      });
      expect(
        await ctl.handle({ id: 1, cmd: "pair", args: { ...args, expect_owner: "me" } }),
      ).toMatchObject({ ok: false, error: { code: "invalid_args" } });
      expect(counts().runs).toBe(0);
    });

    it.each([
      ["another account owns it", { owner: STRANGER }],
      ["the owner cannot be learned", { ownerFails: true }],
    ])("%s: the AI is taken off this computer again and never runs", async (_, o) => {
      const { ctl, forgotten, agents, counts } = setup(1, o);
      ctl.start();
      expect(await ctl.handle({ id: 1, cmd: "pair", args })).toMatchObject({
        ok: false,
        error: { code: "not_your_ai", message: expect.stringContaining("then try again") },
      });
      expect(forgotten).toEqual(["dn"]);
      expect(agents.map((a) => a.device_id)).toEqual(["d0"]);
      expect(counts()).toEqual({ runs: 1, stops: 0 });
    });

    it("the signed-in account goes with the pairing (lower case), so the server can refuse a stranger's token first", async () => {
      const { ctl, pairCalls } = setup(1);
      await ctl.handle({
        id: 1,
        cmd: "pair",
        args: { token: "tok", expect_owner: OWNER.toUpperCase() },
      });
      expect(pairCalls).toEqual([{ token: "tok", expectOwner: OWNER }]);
    });

    it("a token the server refuses as another account's: not_your_ai, nothing to take off, the run loop untouched", async () => {
      const { ctl, forgotten, agents, counts } = setup(1, { serverRefuses: true });
      ctl.start();
      expect(await ctl.handle({ id: 1, cmd: "pair", args })).toMatchObject({
        ok: false,
        error: { code: "not_your_ai", message: expect.stringContaining("then try again") },
      });
      expect(forgotten).toEqual([]);
      expect(agents.map((a) => a.device_id)).toEqual(["d0"]);
      expect(counts()).toEqual({ runs: 1, stops: 0 });
    });

    it("the owner's id is compared without regard to case", async () => {
      const { ctl } = setup(1, { owner: OWNER.toUpperCase() });
      expect(await ctl.handle({ id: 1, cmd: "pair", args })).toMatchObject({ ok: true });
    });

    it("a change of the signed-in account while the pairing waits cancels it", async () => {
      let release!: () => void;
      const slowPair = new Promise<void>((r) => (release = r));
      const { ctl, forgotten, counts } = setup(1, { slowPair });
      expect(await ctl.handle({ id: 2, cmd: "pair_cancel", args: null })).toMatchObject({
        ok: true,
        data: { cancelled: false },
      });
      const p = ctl.handle({ id: 1, cmd: "pair", args });
      expect(await ctl.handle({ id: 2, cmd: "pair_cancel", args: null })).toMatchObject({
        ok: true,
        data: { cancelled: true },
      });
      release();
      expect(await p).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect(forgotten).toEqual(["dn"]);
      expect(counts().runs).toBe(0);
      expect(await ctl.handle({ id: 3, cmd: "pair", args })).toMatchObject({ ok: true });
    });

    it("a cancel waits for the server to be told, and a failed telling puts its step in the error", async () => {
      const order: string[] = [];
      let release!: () => void;
      const slowPair = new Promise<void>((r) => (release = r));
      const { ctl } = setup(1, { slowPair, order, forgetFails: "STEP-TO-FREE-THE-SLOT" });
      const p = ctl.handle({ id: 1, cmd: "pair", args });
      await ctl.handle({ id: 2, cmd: "pair_cancel", args: null });
      release();
      const r = await p;
      order.push("answered");
      expect(order).toEqual(["forgot", "answered"]);
      expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
      expect((r as { error: { message: string } }).error.message).toMatch(
        /Nothing was added\. .*STEP-TO-FREE-THE-SLOT$/,
      );
    });

    it("another account's AI that cannot be told to the server also carries the step", async () => {
      const { ctl } = setup(1, { owner: "other-account", forgetFails: "STEP-TO-FREE-THE-SLOT" });
      const r = await ctl.handle({ id: 1, cmd: "pair", args });
      expect(r).toMatchObject({ ok: false, error: { code: "not_your_ai" } });
      expect((r as { error: { message: string } }).error.message).toContain(
        "STEP-TO-FREE-THE-SLOT",
      );
    });

    it("without a way to learn the owner, the app pairs nothing", async () => {
      const { ctl } = setup();
      const bare = new Controller({
        ...(ctl as unknown as { d: ControlDeps }).d,
        pairOwner: undefined,
      });
      expect(await bare.handle({ id: 1, cmd: "pair", args })).toMatchObject({
        ok: false,
        error: { code: "unsupported" },
      });
    });
  });

  it("validates arguments and unknown commands", async () => {
    const { ctl } = setup();
    expect(await ctl.handle({ id: 1, cmd: "pair", args: { token: "" } })).toMatchObject({
      ok: false,
      error: { code: "invalid_args" },
    });
    expect(
      await ctl.handle({
        id: 2,
        cmd: "pair",
        args: { token: "t", name: "x".repeat(65), expect_owner: OWNER },
      }),
    ).toMatchObject({
      ok: false,
    });
    expect(await ctl.handle({ id: 3, cmd: "status", args: { extra: 1 } })).toMatchObject({
      ok: false,
    });
    expect(await ctl.handle({ id: 4, cmd: "rm -rf" })).toMatchObject({
      ok: false,
      error: { code: "unknown_command" },
    });
  });

  it("a failing start is reported as offline, not thrown", () => {
    const { ctl } = setup();
    const c = new Controller({
      ...({} as ControlDeps),
      version: "1",
      home: "/",
      loadConfig: () => ({ server: "s", agents: [] }),
      startRun: () => {
        throw new Error("no agent is paired");
      },
      readPaused: () => false,
      writePaused: () => undefined,
      formatId: (h) => h,
      pair: async () => {
        throw new Error("x");
      },
    });
    c.start();
    expect(c.lastRunError).toMatch(/no agent/);
    expect(ctl.status().state).toBeDefined();
  });
});

describe("parseRequest", () => {
  it("accepts well-formed lines and rejects the rest", () => {
    expect(parseRequest('{"id":1,"cmd":"status"}')).toEqual({ id: 1, cmd: "status" });
    expect(parseRequest("garbage")).toBeUndefined();
    expect(parseRequest('{"id":"x","cmd":"status"}')).toBeUndefined();
    expect(parseRequest('{"id":-1,"cmd":"status"}')).toBeUndefined();
  });
});

describe("no prompt relay (the pinned approval helper the background program starts is the only window)", () => {
  it("the shell's old answer commands are unknown, and the controller has no prompt channels", async () => {
    const { ctl } = setup();
    for (const cmd of ["roster_decision", "approval_output"]) {
      const r = await ctl.handle({ id: 1, cmd, args: { prompt_id: "0".repeat(32), allow: true } });
      expect(r, cmd).toMatchObject({ ok: false, error: { code: "unknown_command" } });
    }
    expect("rosterChannel" in ctl).toBe(false);
    expect("approvalChannel" in ctl).toBe(false);
  });
});

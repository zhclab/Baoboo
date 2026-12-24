// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { Controller, type AgentLite, type ControlDeps } from "../sidecar/control.js";

const A = "0193a5c2-7b1e-7000-8000-00000000a001";
const B = "0193a5c2-7b1e-7000-8000-00000000b002";
const ai = (device_id: string, owner?: string, desired?: AgentLite["desired"]): AgentLite => ({
  handle: device_id,
  actor_id: `actor-${device_id}`,
  device_id,
  driver: "claude-code",
  ...(owner ? { owner: { actor_id: owner } } : {}),
  ...(desired ? { desired } : {}),
});

type St = { others_running?: true; agents: { device_id: string }[] };
type R = { ok: true; data: St } | { ok: false; error: { code: string; message: string } };

function setup(agents: AgentLite[], o: { holders?: Record<string, string>; broken?: true } = {}) {
  let paused = false;
  const deps: ControlDeps = {
    version: "9.9.9",
    home: "/tmp/x",
    loadConfig: () => ({ server: "https://api.test", agents }),
    startRun: () => ({ engines: [], stop: () => undefined }),
    pair: async () => {
      throw new Error("not used");
    },
    readPaused: () => paused,
    writePaused: (p) => void (paused = p),
    formatId: (h) => `BB ${h}`,
    lockHolder: (a) =>
      o.holders?.[a.device_id] ? { role: o.holders[a.device_id]!, pid: 1 } : undefined,
    setAway: (ids, away) => {
      if (o.broken) throw new Error("the settings cannot be written");
      for (const a of agents)
        if (ids.includes(a.device_id)) {
          if (away && a.desired !== "stopped") a.desired = "away";
          if (!away && a.desired === "away") a.desired = "running";
        }
    },
  };
  const ctl = new Controller(deps);
  ctl.start();
  const ask = (cmd: string, args: unknown) =>
    ctl.handle({ id: 1, cmd, args }) as unknown as Promise<R>;
  const data = async (cmd: string, args: unknown): Promise<St> => {
    const r = await ask(cmd, args);
    if (!r.ok) throw new Error(r.error.code);
    return r.data;
  };
  return { ctl, ask, data, desired: () => agents.map((a) => a.desired ?? "running") };
}

const NOW: Array<[string, object]> = [
  ["nobody, A signed out in this run of the app", { owner: A, left: true }],
  ["nobody, after the app started again", { owner: null }],
  ["B signed in", { owner: B }],
];

describe("AIs of an account that left still run", () => {
  it.each(NOW)("%s: the app says so, and stops them", async (_who, who) => {
    const t = setup([ai("a1", A), ai("a2", A)]);
    expect((await t.data("status", who)).others_running).toBe(true);
    expect((await t.data("stop_others", who)).others_running).toBeUndefined();
    expect(t.desired()).toEqual(["away", "away"]);
    expect((await t.data("status", who)).others_running).toBeUndefined();
  });

  it("B learns that they run, not whose or which they are; B's own AI keeps running", async () => {
    const t = setup([ai("a1", A), ai("b1", B)]);
    const s = await t.data("status", { owner: B });
    expect(s.agents.map((x) => x.device_id)).toEqual(["b1"]);
    expect(JSON.stringify(s)).not.toContain("a1");
    await t.data("stop_others", { owner: B });
    expect(t.desired()).toEqual(["away", "running"]);
  });

  it("an AI no account is recorded for can be stopped too", async () => {
    const t = setup([ai("old")]);
    await t.data("stop_others", { owner: B });
    expect(t.desired()).toEqual(["away"]);
  });

  it("A's next sign-in here brings them back with no click; B's does not, nor the signed-out screen", async () => {
    const t = setup([ai("a1", A), ai("a2", A, "stopped")]);
    await t.data("stop_others", { owner: null });
    await t.data("status", { owner: B });
    await t.data("status", { owner: null });
    await t.data("status", { owner: A, left: true });
    expect(t.desired()).toEqual(["away", "stopped"]);
    await t.data("status", { owner: A });
    expect(t.desired()).toEqual(["running", "stopped"]);
  });

  it("nothing is said to the owner about their own, when all is stopped or paused, or to the tray", async () => {
    const t = setup([ai("a1", A)]);
    expect((await t.data("status", { owner: A })).others_running).toBeUndefined();
    expect((await t.data("status", null)).others_running).toBeUndefined();
    const stopped = setup([ai("a1", A, "stopped")]);
    expect((await stopped.data("status", { owner: B })).others_running).toBeUndefined();
    await t.data("pause", null);
    expect((await t.data("status", { owner: B })).others_running).toBeUndefined();
  });

  it("one a Terminal window keeps online is said, not called stopped", async () => {
    const t = setup([ai("a1", A)], { holders: { a1: "run" } });
    const r = await t.ask("stop_others", { owner: B });
    expect(r).toMatchObject({ ok: false, error: { code: "held" } });
    expect((await t.data("status", { owner: B })).others_running).toBe(true);
    const e = setup([ai("a1", A)], { holders: { a1: "engine" } });
    expect((await e.data("stop_others", { owner: B })).others_running).toBeUndefined();
  });

  it("a stop needs to know who asks; a failed write is an error, and a failed return does not hide the status", async () => {
    const t = setup([ai("a1", A)]);
    expect(await t.ask("stop_others", null)).toMatchObject({
      ok: false,
      error: { code: "invalid_args" },
    });
    expect(t.desired()).toEqual(["running"]);
    const b = setup([ai("a1", A, "away")], { broken: true });
    expect((await b.data("status", { owner: A })).agents).toHaveLength(1);
    const c = setup([ai("a1", A)], { broken: true });
    expect(await c.ask("stop_others", { owner: B })).toMatchObject({ ok: false });
  });
});

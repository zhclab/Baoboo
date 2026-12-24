// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { viewOf } from "../sidecar/background.js";
import { Controller, type AgentLite, type ControlDeps, type EndedWhy } from "../sidecar/control.js";

const A = "0193a5c2-7b1e-7000-8000-00000000a001";
const B = "0193a5c2-7b1e-7000-8000-00000000b002";
const ai = (device_id: string, owner?: string): AgentLite => ({
  handle: `h-${device_id}`,
  actor_id: `actor-${device_id}`,
  device_id,
  driver: "claude-code",
  ...(owner ? { owner: { actor_id: owner } } : {}),
});
type St = {
  others_ended?: true;
  others_running?: true;
  agents: { device_id: string; state: string; ended?: EndedWhy }[];
};
type R = { ok: true; data: St } | { ok: false; error: { code: string; message: string } };

function setup(agents: AgentLite[], ended: Record<string, EndedWhy>, trouble?: "left" | "throws") {
  const removed: string[] = [];
  const away: string[] = [];
  const deps: ControlDeps = {
    version: "9.9.9",
    home: "/tmp/x",
    loadConfig: () => ({ server: "https://api.test", agents: [...agents] }),
    startRun: () => ({
      engines: [],
      stop: () => undefined,
      agentState: (d) => (ended[d] ? { state: "offline", ended: ended[d] } : { state: "online" }),
    }),
    pair: async () => {
      throw new Error("not used");
    },
    readPaused: () => false,
    writePaused: () => undefined,
    formatId: (h) => `BB ${h}`,
    setAway: (ids) => void away.push(...ids),
    removeAgent: async (a) => {
      if (trouble === "throws" && a.device_id === "a1") throw new Error("the key cannot be read");
      removed.push(a.device_id);
      agents = agents.filter((x) => x.device_id !== a.device_id);
      return { clean: trouble !== "left" };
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
  return { ask, data, removed, away };
}

describe("an AI that is over here", () => {
  it.each([
    ["ended", "removed"],
    ["account_deleted", "account_deleted"],
  ])("the background program's %s is told, not a bare offline", (reason, ended) => {
    expect(viewOf({ actual: "failed", reason } as never)).toEqual({ state: "offline", ended });
  });

  it("one refused for another reason can come back: never called over", () => {
    for (const reason of ["refused", "crashed", "replaced", "unusable"])
      expect(viewOf({ actual: "failed", reason } as never)).toEqual({ state: "offline" });
  });

  it("its owner sees which and why; one press removes only what is over", async () => {
    const t = setup([ai("a1", A), ai("a2", A)], { a1: "removed" });
    const s = await t.data("status", { owner: A });
    expect(s.agents.map((a) => a.ended)).toEqual(["removed", undefined]);
    expect(s.others_ended).toBeUndefined();
    const after = await t.data("remove_ended", { owner: A });
    expect(t.removed).toEqual(["a1"]);
    expect(after.agents.map((a) => a.device_id)).toEqual(["a2"]);
  });

  it.each([
    ["nobody signed in", { owner: null }],
    ["the account that just left", { owner: A, left: true }],
    ["the next account", { owner: B }],
  ])("%s: told that there is one, not which, and can remove it", async (_who, who) => {
    const t = setup([ai("a1", A)], { a1: "account_deleted" });
    const s = await t.data("status", who);
    expect(s.others_ended).toBe(true);
    expect(s.others_running).toBeUndefined();
    expect((await t.data("remove_ended", who)).others_ended).toBeUndefined();
    expect(t.removed).toEqual(["a1"]);
  });

  it("another account's AI that still works is never removed, and an ended one is not marked as stopped", async () => {
    const t = setup([ai("a1", A), ai("a2", A), ai("b1", B)], { a1: "removed" });
    await t.data("stop_others", { owner: B });
    expect(t.away).toEqual(["a2"]);
    await t.data("remove_ended", { owner: B });
    expect(t.removed).toEqual(["a1"]);
  });

  it("what could not be erased is an error with its own code; one that fails does not keep the others", async () => {
    const left = setup([ai("a1", A)], { a1: "removed" }, "left");
    expect(await left.ask("remove_ended", { owner: A })).toMatchObject({
      ok: false,
      error: { code: "not_all" },
    });
    const t = setup([ai("a1", A), ai("a2", A)], { a1: "removed", a2: "removed" }, "throws");
    expect(await t.ask("remove_ended", { owner: A })).toMatchObject({
      ok: false,
      error: { code: "failed" },
    });
    expect(t.removed).toEqual(["a2"]);
  });

  it("needs to know who asks, and takes no AI named by the page", async () => {
    const t = setup([ai("a1", A)], { a1: "removed" });
    for (const args of [null, { owner: A, agent_id: "a1" }])
      expect(await t.ask("remove_ended", args)).toMatchObject({
        ok: false,
        error: { code: "invalid_args" },
      });
    expect(t.removed).toEqual([]);
  });

  it("the app's removal is the same one `baoboo ai remove` does", () => {
    const main = fs.readFileSync(path.join(import.meta.dirname, "../sidecar/main.ts"), "utf8");
    expect(/removeAgent: gated\([\s\S]*?\n {4}\}\),/.exec(main)?.[0]).toContain("logoutCommand({");
  });
});

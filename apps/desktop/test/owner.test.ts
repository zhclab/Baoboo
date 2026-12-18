// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { Controller, type AgentLite, type ControlDeps } from "../sidecar/control.js";

const A = "0193a5c2-7b1e-7000-8000-00000000a001";
const B = "0193a5c2-7b1e-7000-8000-00000000b002";
const A_AI = "0193a5c2-7b1e-7000-8000-0000000000a1";
const B_AI = "0193a5c2-7b1e-7000-8000-0000000000b1";

function setup(agents: AgentLite[], pins: Record<string, string> = {}) {
  let paused = false;
  const registered: string[] = [];
  let stopBg = 0;
  let unregistered = 0;
  const deps: ControlDeps = {
    version: "9.9.9",
    home: "/tmp/x",
    loadConfig: () => ({ server: "https://api.test", agents }),
    ownerPin: (a) => pins[a.device_id],
    startRun: () => ({
      engines: [],
      stop: () => undefined,
      agentState: () => ({ state: "online" }),
    }),
    pair: async () => {
      throw new Error("not used");
    },
    stopBackground: async () => {
      stopBg++;
      return { stopped: true, asked: true, service: "x" };
    },
    readPaused: () => paused,
    writePaused: (p) => void (paused = p),
    formatId: (h) => `BB ${h}`,
    registerTools: (h) => {
      registered.push(h);
      return { found: [], results: [] };
    },
    unregisterTools: () => {
      unregistered++;
      return [];
    },
  };
  const ctl = new Controller(deps);
  ctl.start();
  return {
    ctl,
    paused: () => paused,
    registered,
    counts: () => ({ stopBg, unregistered }),
    ask: (cmd: string, args: unknown) => ctl.handle({ id: 1, cmd, args }),
  };
}

const aOnly: AgentLite[] = [
  { handle: "aa", actor_id: A_AI, device_id: "d1", driver: "claude-code", owner: { actor_id: A } },
];
const legacy: AgentLite = { handle: "old", actor_id: "x", device_id: "d0", driver: "codex" };

describe("the page sees and controls only the signed-in account's AIs", () => {
  it("B's status and list show none of A's AIs, and first-run sees nothing paired", async () => {
    const { ask } = setup(aOnly);
    const s = (await ask("status", { owner: B })) as {
      ok: true;
      data: { agents: unknown[]; state: string };
    };
    expect(s.data.agents).toEqual([]);
    expect(s.data.state).toBe("unpaired");
    const l = (await ask("list_agents", { owner: B })) as { ok: true; data: unknown[] };
    expect(l.data).toEqual([]);
  });

  it("A sees A's AI; the owner is matched whatever its letter case", async () => {
    const { ask } = setup(aOnly);
    const s = (await ask("status", { owner: A.toUpperCase() })) as {
      data: { agents: { actor_id: string }[]; state: string };
    };
    expect(s.data.agents.map((x) => x.actor_id)).toEqual([A_AI]);
    expect(s.data.state).toBe("online");
  });

  it("nobody signed in (owner null) sees nothing; an AI with no owner record is nobody's", async () => {
    const { ask } = setup([...aOnly, legacy]);
    const none = (await ask("status", { owner: null })) as { data: { agents: unknown[] } };
    expect(none.data.agents).toEqual([]);
    const a = (await ask("status", { owner: A })) as { data: { agents: { id: string }[] } };
    expect(a.data.agents.map((x) => x.id)).toEqual(["BB aa"]);
  });

  it("the tray (no owner key) still sees every AI on the computer", async () => {
    const { ask } = setup([...aOnly, legacy]);
    const s = (await ask("status", null)) as { data: { agents: unknown[] } };
    expect(s.data.agents).toHaveLength(2);
  });

  it("B cannot pause, resume, stop or take the tools from A's AI", async () => {
    const t = setup(aOnly);
    for (const cmd of ["pause", "resume", "stop_background", "disconnect_tools", "replace_older"]) {
      const r = await t.ask(cmd, { owner: B });
      expect(r).toMatchObject({ ok: false, error: { code: "not_yours" } });
    }
    expect(t.paused()).toBe(false);
    expect(t.counts()).toEqual({ stopBg: 0, unregistered: 0 });
    expect(await t.ask("pause", { owner: null })).toMatchObject({
      ok: false,
      error: { code: "not_yours" },
    });
  });

  it("B cannot set up tools for A's AI, by its id or as 'the first AI here'", async () => {
    const t = setup(aOnly);
    expect(await t.ask("connect_tools", { owner: B, agent_id: A_AI })).toMatchObject({
      ok: false,
      error: { code: "not_paired" },
    });
    expect(await t.ask("connect_tools", { owner: B })).toMatchObject({
      ok: false,
      error: { code: "not_paired" },
    });
    expect(t.registered).toEqual([]);
  });

  it("with A's and B's AIs here, B's first AI is B's own, and pausing (all of them) is refused", async () => {
    const t = setup([
      ...aOnly,
      { handle: "bb", actor_id: B_AI, device_id: "d2", driver: "codex", owner: { actor_id: B } },
    ]);
    expect(await t.ask("connect_tools", { owner: B })).toMatchObject({ ok: true });
    expect(t.registered).toEqual(["bb"]);
    expect(await t.ask("pause", { owner: B })).toMatchObject({
      ok: false,
      error: { code: "not_yours" },
    });
  });

  it("A, who owns every AI here, can pause and resume; the answer is A's view", async () => {
    const t = setup(aOnly);
    const r = (await t.ask("pause", { owner: A })) as {
      ok: true;
      data: { state: string; agents: unknown[] };
    };
    expect(r.ok).toBe(true);
    expect(r.data.state).toBe("paused");
    expect(r.data.agents).toHaveLength(1);
    expect(t.paused()).toBe(true);
    expect(await t.ask("resume", { owner: A })).toMatchObject({ ok: true });
    expect(t.paused()).toBe(false);
  });

  it("an owner that is not an id is refused", async () => {
    const t = setup(aOnly);
    expect(await t.ask("status", { owner: "../a" })).toMatchObject({
      ok: false,
      error: { code: "invalid_args" },
    });
  });
});

describe("an AI with only the old owner pin", () => {
  const pinnedToA = { d0: A.toUpperCase() };

  it("its owner sees and controls it; another account and nobody signed in do not", async () => {
    const t = setup([legacy], pinnedToA);
    const a = (await t.ask("status", { owner: A })) as {
      data: { state: string; agents: { id: string }[] };
    };
    expect(a.data.agents.map((x) => x.id)).toEqual(["BB old"]);
    expect(a.data.state).not.toBe("unpaired");
    const b = (await t.ask("status", { owner: B })) as {
      data: { state: string; agents: unknown[] };
    };
    expect(b.data.agents).toEqual([]);
    const none = (await t.ask("status", { owner: null })) as { data: { agents: unknown[] } };
    expect(none.data.agents).toEqual([]);
    expect(await t.ask("pause", { owner: A })).toMatchObject({ ok: true });
    expect(t.paused()).toBe(true);
    expect(await t.ask("resume", { owner: B })).toMatchObject({
      ok: false,
      error: { code: "not_yours" },
    });
    expect(await t.ask("connect_tools", { owner: A })).toMatchObject({ ok: true });
    expect(t.registered).toEqual(["old"]);
  });

  it("the record in config.yaml wins over a pin that disagrees; no record and no pin is still nobody's", async () => {
    const t = setup([...aOnly, legacy], { d1: B });
    const b = (await t.ask("status", { owner: B })) as { data: { agents: unknown[] } };
    expect(b.data.agents).toEqual([]);
    const a = (await t.ask("status", { owner: A })) as { data: { agents: { id: string }[] } };
    expect(a.data.agents.map((x) => x.id)).toEqual(["BB aa"]);
  });
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { Controller, type ControlDeps } from "../sidecar/control.js";
import { replaceOlderPrograms, REPLACE_SENTENCES } from "../sidecar/replace-older.js";
import { viewOf } from "../sidecar/background.js";
import { parseStatus } from "../src/bridge.js";

const AI = {
  handle: "10000001",
  actor_id: "0193a5c2-7b1e-7000-8000-0000000000a1",
  device_id: "0193a5c2-7b1e-7000-8000-0000000000d1",
  driver: "claude-code",
};

describe("the background program's word reaches the app", () => {
  it("an AI held by an older Baoboo carries held_old; another holder does not", () => {
    const held = {
      actual: "offline",
      reason: "kept_elsewhere",
      detail: "`baoboo run` (process 7)",
    };
    expect(viewOf({ ...held, held_old: true } as never)).toEqual({
      state: "offline",
      held_by: "`baoboo run` (process 7)",
      held_old: true,
    });
    expect(viewOf(held as never)).toEqual({
      state: "offline",
      held_by: "`baoboo run` (process 7)",
    });
  });

  it("the bridge keeps the fields", () => {
    const s = parseStatus({
      version: "1",
      state: "offline",
      paused: false,
      server: "s",
      agents: [
        { id: "x", actor_id: "a", device_id: "d", driver: "c", state: "offline", held_old: true },
      ],
      older_program: true,
      update_notice: { version: "1", changed: ["a"], failed: [] },
    });
    expect(s.older_program).toBe(true);
    expect(s.agents[0]?.held_old).toBe(true);
    expect(s.update_notice?.changed).toEqual(["a"]);
  });
});

function setup(o: { held?: boolean; paused?: boolean; switchedFor?: string } = {}) {
  const calls: string[] = [];
  let marker = o.switchedFor;
  let note: { version: string; changed: string[]; failed: string[]; seq: number } | null = {
    version: "2.0.0",
    changed: ["one thing"],
    failed: [],
    seq: 4,
  };
  const run = {
    engines: [],
    stop: () => calls.push("stopRun"),
    agentState: () => ({
      state: "offline" as const,
      held_by: "`baoboo run` (process 7)",
      ...(o.held ? { held_old: true as const } : {}),
    }),
  };
  const deps: ControlDeps = {
    version: "2.0.0",
    home: "/tmp/x",
    loadConfig: () => ({ server: "s", agents: [AI] }),
    startRun: () => (calls.push("startRun"), run),
    pair: async () => ({ handle: "h", actorId: "a", deviceId: "d", fingerprint: "f" }),
    readPaused: () => !!o.paused,
    writePaused: () => undefined,
    formatId: (h) => h,
    replaceOlder: async () => (calls.push("replace"), { result: "switched" }),
    autoSwitchedVersion: () => marker,
    markAutoSwitched: (v) => ((marker = v), void calls.push(`mark ${v}`)),
    updateNotice: () => note,
    ackUpdateNotice: (seq) => ((note = null), void calls.push(`ack ${seq}`)),
  };
  const ctl = new Controller(deps);
  ctl.start();
  return { calls, ctl, call: (cmd: string) => ctl.handle({ id: 1, cmd }) };
}

describe("the app's status", () => {
  it("says an older program runs the AIs, and switches them by itself once for this version", async () => {
    const { calls, ctl } = setup({ held: true });
    expect(ctl.status()).toMatchObject({ older_program: true, agents: [{ held_old: true }] });
    await new Promise((r) => setTimeout(r, 20));
    ctl.status();
    ctl.status();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c === "replace")).toHaveLength(1);
    expect(calls).toContain("mark 2.0.0");
    expect(calls.indexOf("mark 2.0.0")).toBeLessThan(calls.indexOf("replace"));
  });

  it("does not switch by itself again for a version it already tried, or when nothing older holds an AI, or when paused", async () => {
    for (const o of [
      { held: true, switchedFor: "2.0.0" },
      { held: false },
      { held: true, paused: true },
    ]) {
      const { calls, ctl } = setup(o);
      ctl.status();
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).not.toContain("replace");
    }
  });

  it("the Switch button replaces the older program (our own client steps aside, then comes back)", async () => {
    const { calls, call } = setup({ held: true, switchedFor: "2.0.0" });
    const r = await call("replace_older");
    expect(r).toMatchObject({ ok: true, data: { result: "switched" } });
    expect(calls.slice(-3)).toEqual(["stopRun", "replace", "startRun"]);
  });

  it("carries the update note until Got it, which writes the mark once", async () => {
    const { calls, ctl, call } = setup();
    expect(ctl.status().update_notice).toEqual({
      version: "2.0.0",
      changed: ["one thing"],
      failed: [],
      seq: 4,
    });
    await call("ack_update");
    expect(calls.filter((c) => c.startsWith("ack"))).toEqual(["ack 4"]);
    expect(ctl.status().update_notice).toBeUndefined();
  });

  it("Got it with no note ever shown marks nothing", async () => {
    const { calls, call } = setup();
    await call("ack_update");
    expect(calls.filter((c) => c.startsWith("ack"))).toEqual([]);
  });
});

describe("replaceOlderPrograms: the installer's order", () => {
  const deps = (o: {
    old?: "none" | "stopped" | "not_stopped";
    migrate?: number;
    install?: number;
    item?: boolean;
    service?: string;
  }) => {
    const calls: string[] = [];
    return {
      calls,
      d: {
        loginItemInstalled: () => o.item ?? true,
        stopBackground: async () => (
          calls.push("stopBackground"),
          { stopped: true, asked: true, service: o.service ?? "unloaded" }
        ),
        stopOld: async () => (calls.push("stopOld"), o.old ?? "stopped"),
        migrate: async () => (calls.push("migrate"), o.migrate ?? 0),
        installLoginItem: async () => (calls.push("installLoginItem"), o.install ?? 0),
      },
    };
  };

  it("stops our program and the login item, then the older copy, then updates the data, then loads the login item", async () => {
    const { calls, d } = deps({});
    expect(await replaceOlderPrograms(d)).toEqual({
      result: "switched",
      message: REPLACE_SENTENCES.switched,
    });
    expect(calls).toEqual(["stopBackground", "stopOld", "migrate", "installLoginItem"]);
  });

  it("an older copy that could not be proven or did not let go changes nothing more and says the step", async () => {
    const { calls, d } = deps({ old: "not_stopped" });
    expect(await replaceOlderPrograms(d)).toEqual({
      result: "not_stopped",
      message: REPLACE_SENTENCES.notStopped,
    });
    expect(calls).toEqual(["stopBackground", "stopOld"]);
  });

  it("a login item that could not be unloaded stops everything, and is never called switched", async () => {
    const { calls, d } = deps({ service: "failed" });
    expect(await replaceOlderPrograms(d)).toEqual({
      result: "failed",
      message: REPLACE_SENTENCES.failed,
    });
    expect(calls).toEqual(["stopBackground"]);
  });

  it("no older copy: still brings this version's own login item back", async () => {
    const { calls, d } = deps({ old: "none" });
    expect((await replaceOlderPrograms(d)).result).toBe("nothing");
    expect(calls).toContain("installLoginItem");
  });

  it("no login item before: none is added; a failed update or login item says so", async () => {
    expect(deps({ item: false }).calls).toEqual([]);
    const a = deps({ item: false });
    expect((await replaceOlderPrograms(a.d)).result).toBe("switched");
    expect(a.calls).not.toContain("installLoginItem");
    expect((await replaceOlderPrograms(deps({ migrate: 1 }).d)).result).toBe("failed");
    expect((await replaceOlderPrograms(deps({ install: 1 }).d)).result).toBe("failed");
  });

  it("every sentence is short", () => {
    for (const s of Object.values(REPLACE_SENTENCES)) expect(s.length).toBeLessThanOrEqual(120);
  });
});

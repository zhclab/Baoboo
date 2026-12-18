// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Controller, type ControlDeps } from "../sidecar/control.js";

const AGENT = {
  handle: "11112222",
  actor_id: "0193a5c2-7b1e-7000-8000-00000000a002",
  device_id: "d1",
  driver: "claude-code",
};

function setup(over: Partial<ControlDeps> = {}, agents = [AGENT]) {
  const register = vi.fn((handle: string) => ({
    found: ["claude-code"],
    results: [{ app: "claude-code", ok: true, message: `set up for ${handle}` }],
  }));
  const deps: ControlDeps = {
    version: "1",
    home: "/tmp/x",
    loadConfig: () => ({ server: "s", agents }),
    startRun: () => ({ engines: [], stop: () => undefined }),
    pair: async () => ({ handle: "h", actorId: "a", deviceId: "d", fingerprint: "f" }),
    readPaused: () => false,
    writePaused: () => undefined,
    formatId: (h) => `${h.slice(0, 4)} ${h.slice(4)}`,
    registerTools: register,
    unregisterTools: () => [{ app: "claude-code", ok: true, message: "removed" }],
    ...over,
  };
  const ctl = new Controller(deps);
  ctl.start();
  return { call: (cmd: string, args?: unknown) => ctl.handle({ id: 1, cmd, args }), register, ctl };
}

describe("connect_tools / disconnect_tools", () => {
  it("sets up the paired AI and hands back what was found, what happened, and the sentence to say", async () => {
    const { call, register } = setup();
    const r = await call("connect_tools", null);
    expect(register).toHaveBeenCalledWith("11112222");
    expect(r).toMatchObject({
      ok: true,
      data: {
        found: ["claude-code"],
        results: [{ app: "claude-code", ok: true }],
        sentence: expect.stringContaining("Add this session to Baoboo as Baoboo ID 1111 2222"),
      },
    });
  });
  it("the sentence names the AI as the owner's app does (its name in Baoboo, with the Baoboo ID)", async () => {
    const { call } = setup({
      shareName: async (h) => (h === "11112222" ? "My Claude" : undefined),
    });
    const r = (await call("connect_tools", null)) as { data: { sentence: string } };
    expect(r.data.sentence).toContain(
      "Add this session to Baoboo as My Claude (Baoboo ID 1111 2222)",
    );
  });
  it("picks the AI by actor id; an unknown id and an unpaired computer are refused in words", async () => {
    const two = [
      AGENT,
      { ...AGENT, handle: "33334444", actor_id: "0193a5c2-7b1e-7000-8000-00000000a003" },
    ];
    const { call, register } = setup({}, two);
    await call("connect_tools", { agent_id: "0193a5c2-7b1e-7000-8000-00000000a003" });
    expect(register).toHaveBeenCalledWith("33334444");
    expect(await call("connect_tools", { agent_id: "nope" })).toMatchObject({
      ok: false,
      error: { code: "not_paired" },
    });
    expect(await setup({}, []).call("connect_tools", null)).toMatchObject({
      ok: false,
      error: { code: "not_paired" },
    });
  });
  it("takes no free-form arguments (anything but an actor id is invalid)", async () => {
    const { call, register } = setup();
    expect(await call("connect_tools", { command: "rm -rf /" })).toMatchObject({
      ok: false,
      error: { code: "invalid_args" },
    });
    expect(register).not.toHaveBeenCalled();
    expect(await call("disconnect_tools", { x: 1 })).toMatchObject({ ok: false });
    expect(await call("disconnect_tools", null)).toMatchObject({
      ok: true,
      data: { results: [{ message: "removed" }] },
    });
  });
});

describe("one process per AI: the app says who has it", () => {
  it("another process holding the AI (a `baoboo run`) shows in the status; our own lock does not", () => {
    const holder = { role: "run", pid: 4242 };
    const { ctl } = setup({
      lockHolder: () => holder,
      holderLabel: (r, p) => `${r === "run" ? "`baoboo run`" : r} (process ${p})`,
    });
    expect(ctl.status().agents[0]).toMatchObject({
      held_by: "`baoboo run` (process 4242)",
      state: "offline",
    });
    const own = setup({ lockHolder: () => ({ role: "desktop", pid: process.pid }) });
    expect(own.ctl.status().agents[0]).not.toHaveProperty("held_by");
    expect(setup().ctl.status().agents[0]).not.toHaveProperty("held_by");
  });
});

describe("the shell side (static)", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const tauri = path.join(here, "..", "src-tauri");
  const lib = fs.readFileSync(path.join(tauri, "src/lib.rs"), "utf8");
  const caps = JSON.parse(
    fs.readFileSync(path.join(tauri, "capabilities/default.json"), "utf8"),
  ) as {
    permissions: string[];
  };
  it("the two commands exist, are allowed, and the connect command forwards only a validated actor id", () => {
    for (const c of ["daemon_connect_tools", "daemon_disconnect_tools"]) {
      expect(lib).toMatch(new RegExp(`async fn ${c}\\(`));
      expect(caps.permissions).toContain(`allow-${c.replace(/_/g, "-")}`);
      expect(fs.existsSync(path.join(tauri, `permissions/autogenerated/${c}.toml`))).toBe(true);
    }
    const fn = /async fn daemon_connect_tools[\s\S]*?\n}\n/.exec(lib)![0];
    expect(fn).toContain("is_uuid(&id)");
    expect(fn).toContain('"connect_tools"');
  });
  it("the sidecar registers its own entry point for the tools it sets up", () => {
    const main = fs.readFileSync(path.join(here, "../sidecar/main.ts"), "utf8");
    expect(main).toContain("BAOBOO_ENTRY");
    expect(main).toContain("new BackgroundClient(");
  });
});

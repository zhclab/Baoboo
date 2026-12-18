// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpExecutor } from "../src/adapters/acp/executor.js";
import { AdapterSpecSchema } from "../src/adapters/spec.js";
import type { RunnerOptions, TurnInput, TurnResult } from "../src/adapters/wake-runner.js";

const AGENT = `
let buf = "";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (b) => {
  buf += b;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s-1" } });
    if (m.method === "session/prompt") {
      send({ id: m.id, result: { stopReason: "cancelled" } });
      setTimeout(() => process.exit(0), 20);
    }
  }
});
`;

class Driven extends AcpExecutor {
  turn(t: TurnInput): Promise<TurnResult> {
    return this.runTurn(t);
  }
}

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function cancelledTurn(how: "cancel" | "kill" | "timeout"): Promise<{
  pid: number;
  after: Array<[number, string | number | undefined]>;
  result: TurnResult;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-kill-timers-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "agent.cjs"), AGENT);
  const spec = AdapterSpecSchema.parse({
    name: "acp-timers",
    transport: "acp",
    bin: process.execPath,
    acp_args: [path.join(dir, "agent.cjs")],
    mcp: { mode: "acp" },
    policies: { allow: {}, readonly: {}, confirm: { via: "acp_permission" } },
  });
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const exec = new Driven({
    spec,
    agent: {} as RunnerOptions["agent"],
    runtime: { log } as unknown as RunnerOptions["runtime"],
    host: {} as RunnerOptions["host"],
    agentDir: dir,
    home: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    avail: { seatbelt: false, bwrap: false } as unknown as RunnerOptions["avail"],
    killGraceMs: 300,
    log: log as unknown as RunnerOptions["log"],
  });
  let cancel: ((forceMs?: number) => void) | undefined;
  const t = {
    wake: { id: "w-1", conversation_id: "c-1" },
    confine: false,
    workdir: dir,
    sessionDir: dir,
    managedHome: dir,
    runDir: dir,
    mcpUrl: "http://127.0.0.1:9/mcp",
    token: "t",
    resumeId: undefined,
    resolvedBin: process.execPath,
    timeoutMs: how === "timeout" ? 150 : 30_000,
    roots: [dir],
    waitForTree: true,
    setCancel: (fn: (forceMs?: number) => void) => (cancel = fn),
    wrap: (command: string, args: string[]) => ({ command, args }),
    mapper: {},
    progress: () => {},
    approve: () => Promise.reject(new Error("not asked")),
    prompt: async () => {
      if (how === "cancel") cancel?.();
      if (how === "kill") cancel?.(400);
      if (how === "timeout") await new Promise((r) => setTimeout(r, 250));
      return "hello";
    },
  } as unknown as TurnInput;
  const calls: Array<[number, string | number | undefined]> = [];
  const real = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((p: number, s?: string | number) => {
    calls.push([p, s]);
    return real(p, s);
  });
  const result = await exec.turn(t);
  const ended = calls.length;
  await new Promise((r) => setTimeout(r, 2200));
  return { pid: Math.abs(calls[0]?.[0] ?? 0), after: calls.slice(ended), result };
}

describe("a finished ACP turn leaves no kill behind", () => {
  for (const how of ["cancel", "kill", "timeout"] as const)
    it(`after a ${how} that the agent ends at once, nothing signals the run's group once the turn returned`, async () => {
      const { pid, after, result } = await cancelledTurn(how);
      expect(pid).toBeGreaterThan(0);
      expect(result.exitCode === 0 || result.cancelled || result.timedOut).toBe(true);
      expect(after.filter(([p]) => Math.abs(p) === pid)).toEqual([]);
    });
});

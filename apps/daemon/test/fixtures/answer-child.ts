// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { buildAgentContext } from "../../src/core/agent-context.js";
import { ConfigStore } from "../../src/core/config.js";
import { BindStore } from "../../src/session-bind/bind-store.js";
import { ClaudeCodeHost } from "../../src/session-bind/claude-host.js";
import { BindingDispatcher } from "../../src/session-bind/dispatcher.js";
import { grantStoreFor } from "../../src/session-bind/grants-store.js";
import { TaskEngine } from "../../src/tasks/engine.js";
import { BUILTIN_HOST_RULES } from "../../src/session-bind/host-rules.js";
import type { HostFacts } from "../../src/tasks/host-facts.js";

const a = JSON.parse(process.argv[2]!) as {
  home: string;
  bin: string;
  claudeDir: string;
  wake: never;
  dieAt?: "taken";
};
const cfg = new ConfigStore(a.home).load();
const ctx = buildAgentContext(a.home, cfg.agents[0]!, { logName: "child" });
ctx.serverHas.fn = (c) => !["delivery.v1", "askrule.server.v1", "idgate.server.v1"].includes(c);
if (a.dieAt === "taken") {
  const api = ctx.runtime.api;
  const request = api.request.bind(api);
  api.request = (async (...args: Parameters<typeof request>) => {
    const r = await request(...args);
    if (args[0] === "POST" && /^\/v1\/conversations\/[^/]+\/messages$/.test(args[1]))
      process.kill(process.pid, "SIGKILL");
    return r;
  }) as typeof api.request;
}
const facts: HostFacts = {
  hostVersion: async () => "2.1.325",
  presence: async () => ({ state: "closed" }),
  checkpoint: () => true,
  transcriptBytes: () => 1000,
  records: () => null,
  rules: () => BUILTIN_HOST_RULES,
  addOwnPid: () => undefined,
  removeOwnPid: () => undefined,
  purgeFork: () => true,
};
const bs = new BindStore(ctx.store);
const grants = grantStoreFor(ctx);
const tasks = new TaskEngine({
  rt: ctx.runtime,
  grants: () => grants,
  binding: () => bs.getBinding(),
  facts,
  platform: "darwin",
  claudeBin: a.bin,
  agentDir: ctx.dir,
  env: process.env,
  pollMs: 20,
  deviceKey: ctx.deviceKey,
});
const dispatcher = new BindingDispatcher({
  rt: ctx.runtime,
  ownPublicKey: ctx.deviceKey.publicKeyB64,
  deviceKey: ctx.deviceKey,
  requireRoster: false,
  rosterSettleMs: 0,
  statusSink: { post: async () => undefined },
  timings: { pollMs: 10, tickMs: 20 },
  makeHost: (b, runner) =>
    new ClaudeCodeHost({
      binding: b,
      claudeDir: a.claudeDir,
      platform: "darwin",
      procInfo: () => ({ alive: false }) as never,
      pollMs: 10,
      recentWriteMs: 0,
      resumeRunner: runner,
    }),
  resumeCli: "claude",
  grantStore: grants,
  tasks,
  ownerAsk: false,
});
dispatcher.start();
dispatcher.dispatch(a.wake);
setInterval(() => undefined, 1000);

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { logoutCommand } from "../../src/commands/logout.js";
import { pairCommand, pairStartCommand } from "../../src/commands/pair.js";

const a = JSON.parse(process.argv[2]!) as {
  mode: "code-prompt" | "code-wait" | "token-wait" | "logout";
  home: string;
  server?: string;
  token?: string;
  killAtGuard?: number;
  claudeDir?: string;
};
const die = (): never => {
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
};
if (a.mode === "code-prompt")
  await pairStartCommand({
    home: a.home,
    server: a.server,
    out: () => undefined,
    pollMs: 10,
    confirmOwner: async () => die(),
  });
else if (a.mode === "code-wait")
  await pairStartCommand({
    home: a.home,
    server: a.server,
    out: (l) => {
      if (l.includes("Waiting")) die();
    },
    pollMs: 10,
    confirmOwner: async () => true,
  });
else if (a.mode === "token-wait")
  await pairCommand({
    home: a.home,
    server: a.server,
    token: a.token!,
    pollMs: 10,
    timeoutMs: 20000,
    confirmOwner: async () => true,
    out: (l) => {
      if (l.includes("Waiting")) die();
    },
  });
else {
  let n = 0;
  await logoutCommand({
    home: a.home,
    out: () => undefined,
    env: { CLAUDE_CONFIG_DIR: a.claudeDir },
    fetch: (async () => {
      throw new TypeError("fetch failed (offline)");
    }) as typeof fetch,
    requestMs: 300,
    guard: () => {
      if (++n === a.killAtGuard) die();
    },
  });
}

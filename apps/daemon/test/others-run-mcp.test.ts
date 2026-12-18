// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionServer, mcpCommand } from "../src/commands/mcp.js";
import { OTHERS_RUN_ENV, OTHERS_RUN_NO_TOOLS } from "../src/mcp/others-run.js";

let home: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "other-run-")));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

async function open(env: NodeJS.ProcessEnv): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcpCommand({ home, env, ppid: 1, claudeDir: path.join(home, "claude") }, b);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(a);
  return client;
}

describe("a tool process started inside a friend's run serves no tools", () => {
  it("with the marker: no tools listed, and a call by name is refused", async () => {
    const c = await open({ HOME: home, [OTHERS_RUN_ENV]: "1" });
    try {
      expect((await c.listTools()).tools).toEqual([]);
      const r = await c.callTool({
        name: "im_send_message",
        arguments: { chat_id: "x", content: "hi" },
      });
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r.content)).toContain(OTHERS_RUN_NO_TOOLS);
      for (const s of OTHERS_RUN_NO_TOOLS.split(/(?<=\.)\s+/))
        expect(s.length).toBeLessThanOrEqual(120);
      expect(fs.readdirSync(home)).toEqual([]);
    } finally {
      await c.close();
    }
  });
  it("an odd marker value still counts (closed by default)", async () => {
    const c = await open({ HOME: home, [OTHERS_RUN_ENV]: "" });
    try {
      expect((await c.listTools()).tools).toEqual([]);
    } finally {
      await c.close();
    }
  });
  it("without the marker the session server lists tools (what mcpCommand serves then)", async () => {
    const s = createSessionServer({
      home,
      env: { HOME: home },
      ppid: 1,
      claudeDir: path.join(home, "claude"),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await s.mcp.connect(b);
    const c = new Client({ name: "t", version: "1" });
    await c.connect(a);
    try {
      expect((await c.listTools()).tools.length).toBeGreaterThan(0);
    } finally {
      await c.close();
      await s.close();
    }
  });
});

describe("Ask and Sandbox need no marker", () => {
  it("their environment drops every Baoboo variable, the marker too, and they load only their own tool config", async () => {
    const { askArgs, askEnv } = await import("../src/tasks/ask-claude.js");
    const { sandboxArgs, sandboxEnv } = await import("../src/tasks/sandbox-claude.js");
    const base = { HOME: home, PATH: "/usr/bin", [OTHERS_RUN_ENV]: "1", BAOBOO_SERVER: "http://x" };
    for (const env of [askEnv(base), sandboxEnv(base, home, undefined)])
      expect(Object.keys(env).filter((k) => k.startsWith("BAOBOO_"))).toEqual([]);
    const common = {
      sourceSessionId: "s",
      forkId: "f",
      continueFork: false,
      mcpConfigPath: "/m.json",
      settingsPath: "/s.json",
    };
    for (const args of [askArgs(common), sandboxArgs(common)]) {
      expect(args).toContain("--strict-mcp-config");
      expect(args.filter((a) => a === "--mcp-config")).toHaveLength(1);
      expect(args[args.indexOf("--mcp-config") + 1]).toBe("/m.json");
    }
  });
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, fetch */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const dir = process.env.FAKE_ACP_DIR;
const outDir = process.env.FAKE_ACP_OUT ?? dir;
fs.mkdirSync(outDir, { recursive: true });
const readOut = (f, d) => {
  try {
    return fs.readFileSync(path.join(outDir, f), "utf8").trim();
  } catch {
    return d;
  }
};
const read = (f, d) => {
  try {
    return fs.readFileSync(path.join(dir, f), "utf8").trim();
  } catch {
    return d;
  }
};
const log = (o) => fs.appendFileSync(path.join(outDir, "log.jsonl"), JSON.stringify(o) + "\n");
const sessions = () => JSON.parse(readOut("sessions.json", "{}"));
const saveSessions = (s) => fs.writeFileSync(path.join(outDir, "sessions.json"), JSON.stringify(s));
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let nextId = 1000;
const waiting = new Map();
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    out({ jsonrpc: "2.0", id, method, params });
  });

async function callTool(session, text, chat) {
  const srv = session.mcp.find((s) => s.name === "baoboo");
  if (!srv) {
    log({ event: "no-baoboo-server" });
    return;
  }
  const headers = Object.fromEntries(srv.headers.map((h) => [h.name, h.value]));
  const res = await fetch(srv.url, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "im_send_message", arguments: { chat_id: chat, text } },
    }),
  });
  log({ event: "mcp-call", status: res.status });
}

let cancelResolve;
async function prompt(id, p) {
  const session = sessions()[p.sessionId];
  const text = p.prompt[0].text;
  log({
    event: "prompt",
    sessionId: p.sessionId,
    len: text.length,
    resumedMarker: text.includes("Earlier messages"),
  });
  const chat = /chat_id=([0-9a-f-]+)/.exec(text)?.[1];
  const mode = read("mode", "reply");
  let outcome;
  if (mode === "permission_write" || mode === "permission_exec") {
    const r = await request("session/request_permission", {
      sessionId: p.sessionId,
      toolCall:
        mode === "permission_write"
          ? {
              toolCallId: "t1",
              title: "Write file",
              kind: "edit",
              locations: [{ path: process.env.FAKE_ACP_PATH }],
            }
          : { toolCallId: "t1", title: "rm -rf build", kind: "execute" },
      options: [
        { optionId: "a", name: "Allow", kind: "allow_once" },
        { optionId: "r", name: "Reject", kind: "reject_once" },
      ],
    });
    outcome = r.outcome;
    log({ event: "permission-outcome", outcome });
  }
  if (mode === "permission_baoboo") {
    const r = await request("session/request_permission", {
      sessionId: p.sessionId,
      toolCall: { toolCallId: "t2", title: "baoboo: im_send_message", kind: "other" },
      options: [
        { optionId: "a", name: "Allow", kind: "allow_once" },
        { optionId: "r", name: "Reject", kind: "reject_once" },
      ],
    });
    log({ event: "permission-outcome", outcome: r.outcome });
  }
  if (mode === "hang") {
    await new Promise(() => undefined);
  }
  if (mode === "cancel_aware") {
    await new Promise((r) => {
      cancelResolve = r;
    });
    out({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    return;
  }
  if (mode === "refuse") {
    out({ jsonrpc: "2.0", id, result: { stopReason: "refusal" } });
    return;
  }
  if (mode !== "noreply")
    await callTool(session, `fake reply ${outcome?.optionId ?? ""}`.trim(), chat);
  out({
    jsonrpc: "2.0",
    id,
    result: { stopReason: "end_turn", usage: { inputTokens: 5, outputTokens: 3 } },
  });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === undefined) {
    waiting.get(m.id)?.(m.result);
    waiting.delete(m.id);
    return;
  }
  log({ event: "rpc", method: m.method });
  if (m.method === "initialize") {
    out({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: read("noload") !== "1",
          mcpCapabilities: { http: read("nohttp") !== "1", sse: false },
        },
        authMethods: [],
      },
    });
  } else if (m.method === "session/new") {
    const s = sessions();
    const sid = `S-${Object.keys(s).length + 1}`;
    s[sid] = { mcp: m.params.mcpServers, cwd: m.params.cwd };
    saveSessions(s);
    log({
      event: "new",
      cwd: m.params.cwd,
      mcpNames: m.params.mcpServers.map((x) => x.name),
      mcpType: m.params.mcpServers[0]?.type,
    });
    out({ jsonrpc: "2.0", id: m.id, result: { sessionId: sid } });
  } else if (m.method === "session/load") {
    const s = sessions();
    if (!s[m.params.sessionId]) {
      out({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "unknown session" } });
      return;
    }
    s[m.params.sessionId].mcp = m.params.mcpServers;
    saveSessions(s);
    log({ event: "load", sessionId: m.params.sessionId });
    out({ jsonrpc: "2.0", id: m.id, result: {} });
  } else if (m.method === "session/prompt") {
    prompt(m.id, m.params).catch((e) =>
      out({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: String(e) } }),
    );
  } else if (m.method === "session/cancel") {
    log({ event: "cancel" });
    cancelResolve?.();
  } else if (m.id !== undefined) {
    out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } });
  }
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { makeTempDir, userHome } from "../core/host-paths.js";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { spawn } from "../core/host-spawn.js";
import { buildArgv } from "./argv.js";
import { parseRun } from "./extract.js";
import { JsonRpcPeer } from "./acp/jsonrpc.js";
import { applySeed, attachMcp, detach } from "./mcp-attach.js";
import { adapterEnv } from "./policy.js";
import { resolveBin } from "./wake-runner.js";
import { expand, type Flags, type TemplateVars } from "./template.js";
import type { AdapterSpec } from "./spec.js";
import { startProcess } from "../headless/proc.js";

export type CapResult = "ok" | "failed" | "skipped" | "n/a";
export interface SelfTestReport {
  adapter: string;
  transport: string;
  binary?: string;
  caps: Record<string, CapResult>;
  details: string[];
}

async function startStubMcp(
  token: string,
): Promise<{ url: string; calls: string[]; seen: string[]; stop(): Promise<void> }> {
  const calls: string[] = [];
  const seen: string[] = [];
  const srv = http.createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end("{}");
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
      const body: unknown = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
        : undefined;
      seen.push(String((body as { method?: unknown } | undefined)?.method ?? req.method));
      const mcp = new Server({ name: "baoboo", version: "0" }, { capabilities: { tools: {} } });
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
          {
            name: "im_send_message",
            description: "Record test text in Baoboo's local adapter check.",
            inputSchema: {
              type: "object",
              properties: { chat_id: { type: "string" }, text: { type: "string" } },
              required: ["chat_id", "text"],
            },
          },
        ],
      }));
      mcp.setRequestHandler(CallToolRequestSchema, async (r) => {
        calls.push(String((r.params.arguments as { text?: unknown } | undefined)?.text ?? ""));
        return { content: [{ type: "text", text: "Recorded locally for the adapter check." }] };
      });
      const t = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => void mcp.close().catch(() => undefined));
      await mcp.connect(t);
      await t.handleRequest(req, res, body);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(400).end("{}");
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    seen,
    stop: () => new Promise<void>((r) => (srv.closeAllConnections(), srv.close(() => r()))),
  };
}

export async function selfTest(
  spec: AdapterSpec,
  o: {
    model?: string;
    env?: NodeJS.ProcessEnv;
    home?: string;
    bin?: string;
    timeoutMs?: number;
    out?: (l: string) => void;
  } = {},
): Promise<SelfTestReport> {
  const env = o.env ?? process.env;
  const home = o.home ?? userHome();
  const report: SelfTestReport = {
    adapter: spec.name,
    transport: spec.transport,
    caps: {},
    details: [],
  };
  const bin = resolveBin(
    o.bin ?? env[`BAOBOO_${spec.name.toUpperCase().replace(/-/g, "_")}_BIN`] ?? spec.bin,
    env,
  );
  if (!bin) {
    report.caps.binary = "failed";
    report.details.push(
      `Baoboo can't find ${spec.bin} on this computer. Install it, then run the test again.`,
    );
    return report;
  }
  report.binary = bin;
  report.caps.binary = "ok";
  const token = crypto.randomBytes(16).toString("hex");
  const stub = await startStubMcp(token);
  const work = makeTempDir("baoboo-adapter-test-");
  const runDir = path.join(work, "run");
  fs.mkdirSync(runDir, { recursive: true });
  try {
    if (spec.transport === "acp")
      await acpTest(spec, bin, {
        env,
        work,
        runDir,
        stub,
        token,
        report,
        timeoutMs: o.timeoutMs ?? 120_000,
      });
    else
      await cliTest(spec, bin, {
        env,
        home,
        work,
        runDir,
        stub,
        token,
        model: o.model,
        report,
        timeoutMs: o.timeoutMs ?? 180_000,
      });
  } finally {
    await stub.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
  return report;
}

interface Ctx {
  env: NodeJS.ProcessEnv;
  home?: string;
  work: string;
  runDir: string;
  stub: { url: string; calls: string[]; seen: string[] };
  token: string;
  model?: string;
  report: SelfTestReport;
  timeoutMs: number;
}

async function cliTest(spec: AdapterSpec, bin: string, c: Ctx): Promise<void> {
  const { report } = c;
  const word = "TANGERINE-" + Math.floor(Math.random() * 90 + 10);
  const turn = async (prompt: string, sessionId: string | undefined, resume: boolean) => {
    const vars: TemplateVars = {
      workdir: c.work,
      session_dir: c.work,
      run_dir: c.runDir,
      managed_home: c.runDir,
      mcp_url: c.stub.url,
      mcp_token: c.token,
      approve_tool: "mcp__baoboo__approve",
      env: c.env,
      ...(c.model ? { model: c.model } : {}),
      ...(sessionId ? { session_id: sessionId } : {}),
    };
    if (spec.prompt.delivery === "arg") vars.prompt = prompt;
    if (spec.prompt.delivery === "file") {
      vars.prompt_file = path.join(c.work, "adapter-probe-input.md");
      fs.writeFileSync(vars.prompt_file, prompt);
    }
    applySeed(spec, vars, c.home ?? userHome());
    const att = attachMcp(spec, vars);
    try {
      if (att.configPath) vars.mcp_config = att.configPath;
      const flags: Flags = {
        first: !resume,
        resume,
        confined: false,
        policy: "allow",
        model: !!c.model,
        mcp_config: !!att.configPath,
        add_dirs: [],
      };
      const policyArgs = spec.policies.allow?.args ?? [];
      const argv = buildArgv(spec, vars, flags, { policyArgs, sandboxArgs: [] });
      const set: Record<string, string> = { ...att.env, ...(spec.policies.allow?.env ?? {}) };
      for (const [k, v] of Object.entries(spec.env.set)) set[k] = expand(v, vars);
      const run = await startProcess({
        command: bin,
        args: argv,
        env: adapterEnv(spec, c.env, false, set),
        cwd: c.work,
        stdin: spec.prompt.delivery === "stdin" ? prompt : undefined,
        timeoutMs: c.timeoutMs,
      }).result;
      const parsed =
        spec.output.format === "none"
          ? { failed: false }
          : parseRun(spec.output, run, { file: (t) => expand(t, vars) });
      return { run, parsed };
    } finally {
      detach(att);
    }
  };
  const sid0 = spec.session.mode === "client_generated" ? crypto.randomUUID() : undefined;
  const one = await turn(
    `Remember the code word ${word}. Then call the im_send_message tool of the "baoboo" MCP server with chat_id "test" and the text "ok ${word}".`,
    sid0,
    false,
  );
  report.caps.start = one.run.spawnError
    ? "failed"
    : one.run.exitCode === 0 && !one.run.timedOut
      ? "ok"
      : "failed";
  if (report.caps.start !== "ok")
    report.details.push(
      `The app stopped before it finished the first test message${one.run.timedOut ? " (it took too long)" : ""}. What it said last: ${one.run.stderr.slice(-300).trim() || one.run.stdout.slice(-300).trim() || "nothing"}. Check that ${bin} starts and is signed in on its own, then run \`baoboo adapters test ${spec.name}\` again.`,
    );
  report.caps.mcp_attach =
    c.stub.seen.length > 0 ? "ok" : report.caps.start === "ok" ? "failed" : "skipped";
  report.caps.mcp_tool_call =
    c.stub.calls.length > 0 ? "ok" : report.caps.start === "ok" ? "failed" : "skipped";
  report.caps.session_id =
    spec.session.mode === "none" ? "n/a" : (one.parsed.sessionId ?? sid0) ? "ok" : "failed";
  report.caps.usage = !spec.output.usage ? "n/a" : one.parsed.usage ? "ok" : "failed";
  report.caps.confirm = spec.policies.confirm ? "ok" : "n/a";
  report.caps.readonly = spec.policies.readonly ? "ok" : "n/a";
  if (!spec.resume_args || spec.session.mode === "none") {
    report.caps.resume = "n/a";
    return;
  }
  const sid = one.parsed.sessionId ?? sid0;
  if (!sid || report.caps.start !== "ok") {
    report.caps.resume = "skipped";
    return;
  }
  c.stub.calls.length = 0;
  const two = await turn(
    `What was the code word? Call im_send_message of the "baoboo" MCP server with chat_id "test" and the code word as text.`,
    sid,
    true,
  );
  report.caps.resume = c.stub.calls.some((t) => t.includes(word))
    ? "ok"
    : two.run.exitCode === 0
      ? "failed"
      : "failed";
  if (report.caps.resume === "failed")
    report.details.push(
      `On the second message the app did not remember the first message's code word, so continuing a conversation doesn't work with it yet. Check resume_args in its adapter settings, then run \`baoboo adapters test ${spec.name}\` again.`,
    );
}

async function acpTest(
  spec: AdapterSpec,
  bin: string,
  c: Ctx & { timeoutMs: number },
): Promise<void> {
  const { report } = c;
  const vars = {
    workdir: c.work,
    session_dir: c.work,
    run_dir: c.runDir,
    managed_home: c.runDir,
    env: c.env,
  };
  const set: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.env.set)) set[k] = expand(v, vars);
  const child = spawn(
    bin,
    spec.acp_args.map((a) => expand(a, vars)),
    {
      cwd: c.work,
      env: adapterEnv(spec, c.env, false, set),
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    },
  );
  let err = "";
  child.stderr.on("data", (b: Buffer) => (err += b.toString()));
  child.on("error", (e) => (err += e.message));
  const peer = new JsonRpcPeer(child.stdout, child.stdin, {
    onRequest: async (m, p) => {
      if (m === "session/request_permission") {
        const o = (p as { options?: Array<{ optionId: string; kind: string }> }).options?.find(
          (x) => x.kind === "allow_once",
        );
        report.caps.permission_request = "ok";
        return o
          ? { outcome: { outcome: "selected", optionId: o.optionId } }
          : { outcome: { outcome: "cancelled" } };
      }
      throw new Error("unsupported");
    },
    onNotification: () => undefined,
  });
  try {
    const init = await peer.request<{
      agentCapabilities?: { loadSession?: boolean; mcpCapabilities?: { http?: boolean } };
      authMethods?: unknown[];
    }>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "baoboo-adapter-test", version: "0" },
      },
      60_000,
    );
    report.caps.start = "ok";
    if (init.agentCapabilities?.mcpCapabilities?.http === false)
      report.details.push(
        "This app says it can't take Baoboo's tools the way Baoboo offers them; the tool test below shows whether it does anyway.",
      );
    report.caps.resume = init.agentCapabilities?.loadSession ? "ok" : "failed";
    if (spec.acp_auth_method && (init.authMethods ?? []).length)
      await peer.request("authenticate", { methodId: spec.acp_auth_method }, 60_000);
    const s = await peer.request<{ sessionId: string }>(
      "session/new",
      {
        cwd: c.work,
        mcpServers: [
          {
            type: "http",
            name: "baoboo",
            url: c.stub.url,
            headers: [{ name: "Authorization", value: `Bearer ${c.token}` }],
          },
        ],
      },
      60_000,
    );
    report.caps.session_id = s.sessionId ? "ok" : "failed";
    await peer.request(
      "session/prompt",
      {
        sessionId: s.sessionId,
        prompt: [
          {
            type: "text",
            text: 'Call the im_send_message tool of the "baoboo" MCP server with chat_id "test" and text "ok".',
          },
        ],
      },
      c.timeoutMs,
    );
    report.caps.mcp_tool_call = c.stub.calls.length > 0 ? "ok" : "failed";
    report.caps.mcp_attach = c.stub.seen.length > 0 ? "ok" : "failed";
    report.details.push(
      `What the app asked the test copy of Baoboo: ${c.stub.seen.join(", ") || "nothing"}`,
    );
    report.caps.confirm = report.caps.permission_request === "ok" ? "ok" : "skipped";
  } catch (e) {
    report.caps.start ??= "failed";
    report.details.push(
      `${e instanceof Error ? e.message : String(e)}${err ? ` | stderr: ${err.slice(-300).trim()}` : ""}`,
    );
  } finally {
    peer.close();
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
    }
  }
}

export function formatReport(r: SelfTestReport): string {
  const lines = [`${r.adapter} (${r.transport})${r.binary ? ` ${r.binary}` : ""}`];
  for (const [k, v] of Object.entries(r.caps)) lines.push(`  ${k.padEnd(18)} ${v}`);
  for (const d of r.details) lines.push(`  note: ${d}`);
  return lines.join("\n");
}

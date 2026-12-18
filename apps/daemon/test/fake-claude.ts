// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  hostProcStartEpochMs,
  isClaudeExecutable,
  processIdentity,
  processInfo,
} from "../src/core/proc.js";
import type { ProcInfo } from "../src/session-bind/claude-host.js";

export interface ModelPlan {
  thinkMs?: number;
  holdUntil?: () => boolean;
  text?: string;
  tool?: { chat_id: string; text?: string; file_path?: string };
  steerable?: boolean;
  steerTool?: string;
  hostNotify?: "own" | "other";
  narration?: string;
  approvalMs?: number;
  apiError?: { code: string; text: string };
  ackTool?: string;
  toolHoldMs?: number;
  endHoldUntil?: () => boolean;
  approvalUntil?: () => boolean;
  toolHoldUntil?: () => boolean;
}

async function holdPhase(ms: number | undefined, until?: () => boolean): Promise<void> {
  if (ms) await new Promise((r) => setTimeout(r, ms));
  if (!until) return;
  const end = Date.now() + 20_000;
  while (!until() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

export type Inbound = "deliver" | "hold" | "drop";

export interface FakeClaudeOpts {
  claudeDir: string;
  cwd: string;
  sessionId?: string;
  pid?: number;
  realProcess?: boolean;
  permissionMode?: string;
  modeKey?: string;
  inbound?: Inbound;
  bypassHold?: boolean;
  lieIdleOnce?: boolean;
  version?: string;
  stampVersion?: boolean;
  entrypoint?: string;
  respond?: (text: string, kind: "owner" | "peer") => ModelPlan;
  admit?: (paths: readonly string[], pid: number) => void;
  callTool?: (args: { chat_id: string; text?: string; file_path?: string }) => Promise<unknown>;
}

const uuid = (): string => crypto.randomUUID();

const live = new Set<FakeClaude>();

const SESSION_SCRIPT = `
// a fake Claude Code session process (apps/daemon/test/fake-claude.ts): it only lives, and ends when its starter is gone
const parent = Number(process.argv[2]);
const gone = () => {
  if (process.ppid !== parent) return true;
  try { process.kill(parent, 0); return false; } catch { return true; }
};
setInterval(() => { if (gone()) process.exit(0); }, 250);
process.on("SIGTERM", () => process.exit(0));
// As a real session starts its MCP servers, this process starts a program on request (one JSON line on stdin) as its own
// child, its stdio relayed over the unix socket the request names (the child's parent is this session: the tool process's identity)
const kids = new Set();
process.on("exit", () => { for (const k of kids) try { k.kill("SIGTERM"); } catch {} });
let buf = "";
process.stdin.on("data", (b) => {
  buf += String(b);
  for (let i; (i = buf.indexOf("\\n")) >= 0; ) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let r; try { r = JSON.parse(line); } catch { continue; }
    const k = require("node:child_process").spawn(r.command, r.args, { env: r.env, stdio: ["pipe", "pipe", "pipe"] });
    kids.add(k);
    const sock = require("node:net").connect(r.sock);
    k.stdout.pipe(sock); sock.pipe(k.stdin);
    if (r.err) k.stderr.pipe(require("node:fs").createWriteStream(r.err));
    k.on("exit", () => { kids.delete(k); sock.end(); });
    sock.on("close", () => { try { k.kill("SIGTERM"); } catch {} });
    sock.on("error", () => undefined);
  }
});
process.stdout.write("ready\\n");
`;

export function makeFakeClaudeBin(root: string = process.env.BAOBOO_TEST_RUN_ROOT ?? os.tmpdir()): {
  script: string;
  bin: string;
  pids: string;
  remove: () => void;
} {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(root), "fake-claude-"));
  const node = fs.realpathSync(process.execPath);
  fs.mkdirSync(path.join(dir, "claude", "versions"), { recursive: true });
  const bin = path.join(dir, "claude", "versions", "claude");
  fs.copyFileSync(node, bin);
  fs.chmodSync(bin, 0o755);
  const lib = path.join(path.dirname(path.dirname(node)), "lib");
  if (fs.existsSync(lib)) fs.symlinkSync(lib, path.join(dir, "claude", "lib"));
  fs.mkdirSync(path.join(dir, "session"));
  const script = path.join(dir, "session", "claude");
  fs.writeFileSync(script, `#!${bin}\n${SESSION_SCRIPT}`, { mode: 0o755 });
  const pids = path.join(dir, "pids");
  fs.mkdirSync(pids);
  process.env.FAKE_CLAUDE_SESSION = script;
  process.env.FAKE_CLAUDE_PIDS = pids;
  return {
    script,
    bin,
    pids,
    remove: () => {
      for (const f of fs.existsSync(pids) ? fs.readdirSync(pids) : []) {
        const [pid, start] = [Number(f), Number(fs.readFileSync(path.join(pids, f), "utf8"))];
        const k = processInfo(pid);
        if (
          !Number.isSafeInteger(pid) ||
          pid <= 1 ||
          !k.alive ||
          k.startEpochMs === undefined ||
          Math.abs(k.startEpochMs - start) > 2000
        )
          continue;
        try {
          process.kill(pid, "SIGKILL");
        } catch {
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function fakeSessionSelfCheck(pid: number, procStart: string): string[] {
  const k = processInfo(pid);
  const why: string[] = [];
  if (!k.alive) return [`process ${pid} is not running`];
  if (k.startEpochMs === undefined)
    why.push(`the start of process ${pid} cannot be read (processInfo gives no startEpochMs)`);
  if (k.exe === undefined)
    why.push(`the executable of process ${pid} cannot be read (processInfo gives no exe)`);
  else if (!isClaudeExecutable(k.exe))
    why.push(
      `the executable of process ${pid} is ${k.exe}, which the product does not accept as Claude Code`,
    );
  if (k.startEpochMs !== undefined) {
    const id = processIdentity({ procStart }, k);
    const claimed = hostProcStartEpochMs(procStart);
    if (id !== "same" && claimed === undefined)
      why.push(`the registry start "${procStart}" is in no form the product reads`);
    else if (id !== "same" && claimed !== undefined && Math.abs(claimed - k.startEpochMs) > 2000)
      why.push(
        `the registry start "${procStart}" differs from the kernel's start (${new Date(k.startEpochMs).toISOString()}) by ${Math.round(Math.abs(claimed - k.startEpochMs))} ms`,
      );
  }
  return why;
}

export async function disposeAllFakeClaudes(): Promise<void> {
  for (const c of [...live]) await c.dispose();
}

let ownBin: ReturnType<typeof makeFakeClaudeBin> | undefined;
function sessionScript(): string {
  const s = process.env.FAKE_CLAUDE_SESSION;
  if (s && fs.existsSync(s)) return s;
  ownBin = makeFakeClaudeBin(os.tmpdir());
  return ownBin.script;
}
export async function disposeFakeClaudeHosts(): Promise<void> {
  await disposeAllFakeClaudes();
  if (!ownBin) return;
  ownBin.remove();
  ownBin = undefined;
  delete process.env.FAKE_CLAUDE_SESSION;
  delete process.env.FAKE_CLAUDE_PIDS;
}

export class FakeClaude {
  readonly claudeDir: string;
  readonly cwd: string;
  sessionId: string;
  pid: number;
  permissionMode: string;
  modeKey: string;
  inbound: Inbound;
  version: string;
  private stampVersion: boolean;
  entrypoint: string;
  status: "idle" | "busy" | "waiting" = "idle";
  waitingFor: string | undefined;
  respond: NonNullable<FakeClaudeOpts["respond"]>;
  private readonly admit: FakeClaudeOpts["admit"];
  callTool: FakeClaudeOpts["callTool"];
  alive = true;
  sockPath: string;
  readonly token = crypto.randomBytes(8).toString("hex");
  readonly childToken = crypto.randomBytes(8).toString("hex");
  bypassHold: boolean;
  lieIdleOnce: boolean;
  authSeen: boolean[] = [];
  received: string[] = [];
  heldMessages: string[] = [];
  private server: net.Server | undefined;
  private queue: Array<{ kind: "owner" | "peer"; text: string; done?: () => void }> = [];
  private looping = false;
  private running: Promise<void> | undefined;
  private lastUuid: string | undefined;
  turns: Array<{ kind: "owner" | "peer"; text: string }> = [];
  deliverDelayMs = 0;

  constructor(o: FakeClaudeOpts) {
    this.claudeDir = o.claudeDir;
    this.cwd = o.cwd;
    this.sessionId = o.sessionId ?? uuid();
    this.realProcess = !!o.realProcess;
    this.pid = o.realProcess ? 0 : (o.pid ?? 40_000 + Math.floor(Math.random() * 20_000));
    this.permissionMode = o.permissionMode ?? "default";
    this.modeKey = o.modeKey ?? "permissionMode";
    this.inbound = o.inbound ?? "deliver";
    this.bypassHold = o.bypassHold ?? false;
    this.lieIdleOnce = o.lieIdleOnce ?? false;
    this.version = o.version ?? "2.1.325";
    this.stampVersion = o.stampVersion ?? true;
    this.entrypoint = o.entrypoint ?? "cli";
    this.admit = o.admit;
    this.respond = o.respond ?? ((t) => ({ text: `answer to: ${t.slice(-20)}`, thinkMs: 5 }));
    this.callTool = o.callTool;
    this.sockPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fcs-")), `${this.pid}.sock`);
  }

  private readonly realProcess: boolean;
  private host: ChildProcess | undefined;

  private async startHost(): Promise<void> {
    const script = sessionScript();
    const child = spawn(script, [String(process.pid)], { stdio: ["pipe", "pipe", "pipe"] });
    this.host = child;
    child.stdin!.on("error", () => undefined);
    live.add(this);
    let stderr = "";
    child.stderr!.on("data", (b) => (stderr += String(b)));
    await new Promise<void>((resolve, reject) => {
      const fail = (m: string) => (clearTimeout(t), reject(new Error(m)));
      const t = setTimeout(
        () =>
          fail(`the fake session process ${script} did not start within 15 s: ${stderr.trim()}`),
        15_000,
      );
      child.once("error", (e) =>
        fail(`the fake session process ${script} could not start: ${e.message}`),
      );
      child.once("exit", (c, sig) =>
        fail(`the fake session process ${script} ended at start (${sig ?? c}): ${stderr.trim()}`),
      );
      child.stdout!.once("data", () => (clearTimeout(t), resolve()));
    });
    child.removeAllListeners("exit");
    const pid = child.pid!;
    const k = processInfo(pid);
    if (!k.alive || k.startEpochMs === undefined)
      throw new Error(
        `the fake session process ${pid} does not pass the product's checks: its start cannot be read (processInfo gives no startEpochMs)`,
      );
    this.pid = pid;
    this.startedAt = new Date(k.startEpochMs);
    this.sockPath = path.join(path.dirname(this.sockPath), `${pid}.sock`);
    const pids = process.env.FAKE_CLAUDE_PIDS;
    if (pids) fs.writeFileSync(path.join(pids, String(pid)), String(k.startEpochMs));
    const why = fakeSessionSelfCheck(pid, this.fmt(true));
    if (why.length > 0)
      throw new Error(
        `the fake session process ${pid} (${script}) would not be accepted by the product: ${why.join("; ")}`,
      );
  }

  async dispose(): Promise<void> {
    await this.stop();
    const h = this.host;
    this.host = undefined;
    live.delete(this);
    if (!h) return;
    if (h.exitCode === null && h.signalCode === null) {
      const gone = new Promise<void>((r) => h.once("exit", () => r()));
      h.kill("SIGTERM");
      const t = setTimeout(() => h.kill("SIGKILL"), 3000);
      await gone;
      clearTimeout(t);
    }
    const pids = process.env.FAKE_CLAUDE_PIDS;
    if (pids) fs.rmSync(path.join(pids, String(h.pid)), { force: true });
  }

  get transcriptFile(): string {
    return path.join(
      this.claudeDir,
      "projects",
      this.cwd.replace(/[^A-Za-z0-9]/g, "-"),
      `${this.sessionId}.jsonl`,
    );
  }
  private get keyFile(): string {
    return path.join(this.claudeDir, "sessions", `${this.pid}.${"ab12".repeat(8)}.key`);
  }
  private get registryFile(): string {
    return path.join(this.claudeDir, "sessions", `${this.pid}.json`);
  }
  private startedAt = new Date(Date.UTC(2026, 10, 10, 23, 58, 21));
  private fmt(utc: boolean): string {
    const d = this.startedAt;
    const D = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const g = (u: () => number, l: () => number): number => (utc ? u() : l());
    const p2 = (n: number): string => String(n).padStart(2, "0");
    return `${
      D[
        g(
          () => d.getUTCDay(),
          () => d.getDay(),
        )
      ]
    } ${
      M[
        g(
          () => d.getUTCMonth(),
          () => d.getMonth(),
        )
      ]
    } ${g(
      () => d.getUTCDate(),
      () => d.getDate(),
    )} ${p2(
      g(
        () => d.getUTCHours(),
        () => d.getHours(),
      ),
    )}:${p2(
      g(
        () => d.getUTCMinutes(),
        () => d.getMinutes(),
      ),
    )}:${p2(
      g(
        () => d.getUTCSeconds(),
        () => d.getSeconds(),
      ),
    )} ${g(
      () => d.getUTCFullYear(),
      () => d.getFullYear(),
    )}`;
  }
  procInfo = (pid: number): ProcInfo =>
    pid === this.pid && this.alive
      ? { alive: true, start: this.fmt(false), exe: "claude" }
      : { alive: false };

  async start(): Promise<this> {
    if (this.realProcess && !this.host) await this.startHost();
    this.admit?.([path.dirname(this.transcriptFile), this.registryFile, this.keyFile], this.pid);
    fs.mkdirSync(path.dirname(this.transcriptFile), { recursive: true });
    if (!fs.existsSync(path.join(this.claudeDir, "sessions")))
      fs.mkdirSync(path.join(this.claudeDir, "sessions"), { recursive: true });
    if (!fs.existsSync(this.transcriptFile)) fs.writeFileSync(this.transcriptFile, "");
    this.writeRegistry();
    fs.writeFileSync(this.keyFile, JSON.stringify({ peerToken: this.token }));
    this.server = net.createServer((c) => this.onConnection(c));
    fs.mkdirSync(path.dirname(this.sockPath), { recursive: true });
    await new Promise<void>((r) => this.server!.listen(this.sockPath, r));
    return this;
  }

  spawnChild(o: {
    command: string;
    args: string[];
    env: Record<string, string>;
    sock: string;
    err?: string;
  }): void {
    if (!this.host?.stdin)
      throw new Error("spawnChild needs a realProcess session that is running");
    this.host.stdin.write(JSON.stringify(o) + "\n");
  }

  async stop(): Promise<void> {
    this.alive = false;
    await this.running?.catch(() => undefined);
    fs.rmSync(this.registryFile, { force: true });
    if (this.admit) fs.rmSync(this.keyFile, { force: true });
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    fs.rmSync(path.dirname(this.sockPath), { recursive: true, force: true });
  }

  async reopen(): Promise<void> {
    this.alive = true;
    this.status = "idle";
    await this.start();
  }

  private writeRegistry(): void {
    fs.writeFileSync(
      this.registryFile,
      JSON.stringify({
        pid: this.pid,
        sessionId: this.sessionId,
        cwd: this.cwd,
        startedAt: Date.now(),
        procStart: this.fmt(true),
        version: this.version,
        peerProtocol: 1,
        kind: "interactive",
        entrypoint: this.entrypoint,
        messagingSocketPath: this.sockPath,
        name: "fake session",
        status: this.lieIdleOnce && this.received.length === 0 ? "idle" : this.status,
        ...(this.status === "waiting"
          ? { waitingFor: this.waitingFor ?? "permission prompt" }
          : {}),
        updatedAt: Date.now(),
        statusUpdatedAt: Date.now(),
      }),
    );
  }
  private setStatus(s: "idle" | "busy" | "waiting"): void {
    this.status = s;
    this.writeRegistry();
  }

  clear(): void {
    this.sessionId = uuid();
    this.lastUuid = undefined;
    fs.mkdirSync(path.dirname(this.transcriptFile), { recursive: true });
    fs.writeFileSync(this.transcriptFile, "");
    this.writeRegistry();
  }

  private onConnection(c: net.Socket): void {
    let buf = "";
    let authed = false;
    let child = false;
    c.on("data", (d) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let j: { type?: string; token?: string; message?: { content?: string } };
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (j.type === "auth") {
          authed = j.token === this.token || j.token === this.childToken;
          child = j.token === this.childToken;
          this.authSeen.push(authed);
          continue;
        }
        if (j.type === "user" && typeof j.message?.content === "string")
          this.accept(j.message.content, child);
      }
    });
    c.on("error", () => undefined);
  }

  private accept(text: string, fromChild = false): void {
    this.received.push(text);
    if (this.bypassHold && !fromChild) {
      this.heldMessages.push(text);
      return;
    }
    if (this.inbound === "drop") return;
    if (this.inbound === "hold") {
      this.heldMessages.push(text);
      return;
    }
    this.writeRegistry();
    if (this.steerable && this.status === "busy") {
      this.rawLine({ type: "queue-operation", operation: "enqueue", content: text });
      this.steered.push({ text, done: () => undefined, peer: true });
      return;
    }
    if (this.deliverDelayMs > 0) setTimeout(() => this.enqueue("peer", text), this.deliverDelayMs);
    else this.enqueue("peer", text);
  }

  releaseHeld(): void {
    for (const t of this.heldMessages.splice(0)) this.enqueue("peer", t);
  }

  ownerTurn(text: string): Promise<void> {
    return new Promise((resolve) => {
      if (this.steerable && this.status === "busy") {
        this.rawLine({ type: "queue-operation", operation: "enqueue", content: text });
        this.steered.push({ text, done: resolve });
        return;
      }
      this.enqueue("owner", text, resolve);
    });
  }

  private lastMerged: Array<{ text: string; done: () => void; peer?: boolean }> = [];
  private steerable = false;
  private steered: Array<{ text: string; done: () => void; peer?: boolean }> = [];
  private rawLine(o: Record<string, unknown>): void {
    try {
      fs.appendFileSync(
        this.transcriptFile,
        JSON.stringify({
          ...o,
          sessionId: this.sessionId,
          ...(this.stampVersion ? { timestamp: new Date().toISOString() } : {}),
        }) + "\n",
      );
    } catch {
    }
  }

  private enqueue(kind: "owner" | "peer", text: string, done?: () => void): void {
    this.queue.push({ kind, text, done });
    if (!this.looping) this.running = this.loop();
  }

  private async loop(): Promise<void> {
    if (this.looping) return;
    this.looping = true;
    try {
      while (this.queue.length > 0 && this.alive) {
        const t = this.queue.shift()!;
        await this.runTurn(t.kind, t.text);
        for (const m of this.lastMerged.splice(0)) m.done();
        t.done?.();
      }
    } finally {
      this.looping = false;
      if (this.alive) this.setStatus("idle");
    }
  }

  private append(rec: Record<string, unknown>, linked = true): string {
    const id = uuid();
    const full = {
      ...rec,
      ...(this.stampVersion
        ? {
            isSidechain: false,
            version: this.version,
            cwd: this.cwd,
            entrypoint: this.entrypoint,
            ...(rec.type === "assistant" ? { requestId: `req_${uuid().slice(0, 8)}` } : {}),
          }
        : {}),
      uuid: id,
      parentUuid: linked ? (this.lastUuid ?? null) : null,
      sessionId: this.sessionId,
      timestamp: new Date().toISOString(),
    };
    try {
      fs.appendFileSync(this.transcriptFile, JSON.stringify(full) + "\n");
    } catch {
    }
    if (linked) this.lastUuid = id;
    return id;
  }
  private noise(): void {
    if (!fs.existsSync(this.transcriptFile)) return;
    fs.appendFileSync(
      this.transcriptFile,
      JSON.stringify({
        type: "permission-mode",
        [this.modeKey]: this.permissionMode,
        sessionId: this.sessionId,
      }) + "\n",
    );
    fs.appendFileSync(
      this.transcriptFile,
      JSON.stringify({ type: "last-prompt", lastPrompt: "x", sessionId: this.sessionId }) + "\n",
    );
  }

  private async runTurn(kind: "owner" | "peer", text: string): Promise<void> {
    this.setStatus("busy");
    this.turns.push({ kind, text });
    const plan = this.respond(text, kind);
    this.steerable = !!plan.steerable;
    this.steered = [];
    const content =
      kind === "peer"
        ? `Another Claude session sent a message:\n${text}\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf.`
        : text;
    this.noise();
    if (this.stampVersion)
      this.rawLine({ type: "queue-operation", operation: "dequeue", content: text });
    else if (fs.existsSync(this.transcriptFile))
      fs.appendFileSync(
        this.transcriptFile,
        JSON.stringify({ type: "queue-operation", operation: "dequeue", content: text }) + "\n",
      );
    this.append({
      type: "user",
      message: { role: "user", content },
      [this.modeKey]: this.permissionMode,
    });
    this.append({ type: "attachment", attachment: { type: "skill_listing" } });
    this.append({
      type: "attachment",
      attachment: { type: this.stampVersion ? "date" : "date_change" },
    });
    await holdPhase(plan.thinkMs ?? 5, plan.holdUntil);
    if (plan.approvalMs || plan.approvalUntil) {
      this.waitingFor = "permission prompt";
      this.setStatus("waiting");
      await holdPhase(plan.approvalMs, plan.approvalUntil);
      this.setStatus("busy");
    }
    if (plan.apiError) {
      this.append({
        type: "assistant",
        error: plan.apiError.code,
        isApiErrorMessage: true,
        message: {
          id: `msg_${uuid().slice(0, 8)}`,
          role: "assistant",
          model: "<synthetic>",
          content: [{ type: "text", text: plan.apiError.text }],
          stop_reason: "stop_sequence",
        },
      } as never);
      this.append({ type: "system", subtype: "turn_duration" } as never);
      if (this.alive) this.setStatus("idle");
      return;
    }
    const msgId = `msg_${uuid().slice(0, 8)}`;
    const mergedOwner: Array<{ text: string; done: () => void; peer?: boolean }> = [];
    if (plan.narration) {
      this.append({
        type: "assistant",
        message: {
          id: `msg_${uuid().slice(0, 8)}`,
          role: "assistant",
          content: [{ type: "text", text: plan.narration }],
          stop_reason: "tool_use",
        },
      });
    }
    if (plan.tool && this.callTool) {
      const toolId = `toolu_${uuid().slice(0, 8)}`;
      this.append({
        type: "assistant",
        message: {
          id: msgId,
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: toolId,
              name: "mcp__baoboo__im_send_message",
              input: plan.tool,
            },
          ],
          stop_reason: "tool_use",
        },
      });
      await holdPhase(plan.toolHoldMs, plan.toolHoldUntil);
      let result = "ok";
      let isError = false;
      try {
        await this.callTool(plan.tool);
      } catch (e) {
        isError = true;
        result = String((e as Error).message ?? e);
      }
      this.append({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: toolId, content: result, is_error: isError },
          ],
        },
        toolUseResult: result,
      });
    }
    if (plan.ackTool) {
      const toolId = `toolu_${uuid().slice(0, 8)}`;
      this.append({
        type: "assistant",
        message: {
          id: `msg_${uuid().slice(0, 8)}`,
          role: "assistant",
          content: [{ type: "tool_use", id: toolId, name: plan.ackTool, input: {} }],
          stop_reason: "tool_use",
        },
      });
      this.append({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: toolId, content: "ok" }],
        },
        toolUseResult: "ok",
      });
    }
    let steerToolId = "";
    if (plan.steerable) {
      if (!(plan.tool && this.callTool)) {
        const toolId = `toolu_${uuid().slice(0, 8)}`;
        steerToolId = toolId;
        this.append({
          type: "assistant",
          message: {
            id: `msg_${uuid().slice(0, 8)}`,
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: toolId,
                name: plan.steerTool ?? "Bash",
                input: { command: "make" },
              },
            ],
            stop_reason: "tool_use",
          },
        });
        await new Promise((r) => setTimeout(r, 120));
        this.append({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolId, content: "ok" }],
          },
        });
      } else await new Promise((r) => setTimeout(r, 120));
      if (plan.hostNotify)
        this.append({
          type: "attachment",
          attachment: {
            type: "queued_command",
            prompt: `<task-notification>\n<task-id>bg1</task-id>\n<tool-use-id>${plan.hostNotify === "own" ? steerToolId : "bg-somebody-else"}</tool-use-id>\n<status>completed</status>\n</task-notification>`,
            source_uuid: uuid(),
            delivery_id: uuid(),
            commandMode: "task-notification",
            origin: { kind: "task-notification", producer: "session-task" },
          },
        });
      for (const m of this.steered.splice(0)) {
        this.append({
          type: "attachment",
          attachment: {
            type: "queued_command",
            prompt: m.text,
            source_uuid: uuid(),
            delivery_id: uuid(),
            ...(m.peer
              ? {}
              : { commandMode: "prompt", origin: { kind: "human" }, humanTurn: true }),
          },
        });
        this.rawLine({ type: "queue-operation", operation: "remove", content: m.text });
        mergedOwner.push(m);
      }
      this.steerable = false;
    }
    if (plan.endHoldUntil) await holdPhase(undefined, plan.endHoldUntil);
    if (plan.text !== undefined) {
      if (mergedOwner.length > 0)
        plan.text = [
          plan.text,
          ...mergedOwner.map((m) => this.respond(m.text, m.peer ? "peer" : "owner").text ?? ""),
        ].join("\n");
      this.append({
        type: "assistant",
        message: {
          id: `msg_${uuid().slice(0, 8)}`,
          role: "assistant",
          content: [{ type: "text", text: plan.text }],
          stop_reason: "end_turn",
        },
      });
    } else {
      this.append({
        type: "assistant",
        message: {
          id: `msg_${uuid().slice(0, 8)}`,
          role: "assistant",
          content: [{ type: "thinking", thinking: "done" }],
          stop_reason: "end_turn",
        },
      });
    }
    this.append({ type: "system", subtype: "turn_duration", durationMs: 5 });
    this.lastMerged = mergedOwner;
  }

  openingPrompt(text = "let's start", o: { measured?: boolean } = {}): void {
    const stamp = this.stampVersion;
    if (o.measured) this.stampVersion = true;
    try {
      this.writeOpening(text);
    } finally {
      this.stampVersion = stamp;
    }
  }

  private writeOpening(text: string): void {
    if (this.stampVersion)
      this.rawLine({ type: "queue-operation", operation: "dequeue", content: text });
    this.append({
      type: "user",
      message: { role: "user", content: text },
      [this.modeKey]: this.permissionMode,
    });
    this.append({
      type: "assistant",
      message: {
        id: `msg_${uuid().slice(0, 8)}`,
        role: "assistant",
        content: [{ type: "text", text: "Ready." }],
        stop_reason: "end_turn",
      },
    });
    this.append({ type: "system", subtype: "turn_duration", durationMs: 5 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  records(): Array<Record<string, any>> {
    return fs
      .readFileSync(this.transcriptFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
  }
}

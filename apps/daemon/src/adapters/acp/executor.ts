// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "../../core/host-spawn.js";
import { setTimeout as sleep } from "node:timers/promises";
import { MCP_SERVER_NAME, MCP_TOOL_NAMES, P1_MCP_TOOL_NAMES } from "@baoboo/protocol";
import type { ParsedRun, TokenUsage } from "../../headless/cli-types.js";
import {
  groupAlive,
  killGroup,
  runBoundMs,
  trackGroup,
  untrackGroup,
} from "../../headless/proc.js";
import { adapterEnv } from "../policy.js";
import { expand } from "../template.js";
import { runStatus } from "../../status/lifecycle.js";
import type { acpMapper } from "../../status/mappers/hosts.js";
import { AdapterWakeRunner, type TurnInput, type TurnResult } from "../wake-runner.js";
import { JsonRpcPeer, RpcError } from "./jsonrpc.js";

export const ACP_PROTOCOL_VERSION = 1;

interface PermissionOption {
  optionId: string;
  name?: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}
interface PermissionParams {
  sessionId: string;
  toolCall: {
    toolCallId?: string;
    title?: string;
    kind?: string;
    rawInput?: unknown;
    locations?: Array<{ path?: string }>;
  };
  options: PermissionOption[];
}

export function acpToolName(kind: string | undefined): string {
  switch (kind) {
    case "edit":
    case "delete":
    case "move":
      return "Write";
    case "execute":
      return "Bash";
    case "read":
      return "Read";
    case "search":
      return "Grep";
    case "fetch":
      return "WebFetch";
    case "think":
      return "Think";
    default:
      return "Tool";
  }
}

const OWN_MCP_TOOLS: ReadonlySet<string> = new Set<string>([
  ...MCP_TOOL_NAMES,
  ...P1_MCP_TOOL_NAMES,
]);
const TOOL_FORMS = [
  /^([a-z_]+)$/,
  new RegExp(`^${MCP_SERVER_NAME}: ([a-z_]+)$`),
  new RegExp(`^mcp__${MCP_SERVER_NAME}__([a-z_]+)$`),
  new RegExp(`^${MCP_SERVER_NAME}__([a-z_]+)$`),
  new RegExp(`^([a-z_]+) \\(${MCP_SERVER_NAME} MCP Server\\)$`),
];
const NOT_A_BAOBOO_KIND = new Set(["execute", "edit", "delete", "move", "read"]);
export function isBaobooTool(
  title: string | undefined,
  _raw: unknown,
  kind?: string,
  locations?: ReadonlyArray<{ path?: string }>,
): boolean {
  if (kind !== undefined && NOT_A_BAOBOO_KIND.has(kind)) return false;
  if (locations && locations.length > 0) return false;
  const t = (title ?? "").trim();
  for (const re of TOOL_FORMS) {
    const m = re.exec(t);
    if (m && OWN_MCP_TOOLS.has(m[1]!)) return true;
  }
  return false;
}

export function permissionInput(p: PermissionParams): Record<string, unknown> {
  const raw =
    p.toolCall.rawInput && typeof p.toolCall.rawInput === "object"
      ? (p.toolCall.rawInput as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = { ...raw };
  const loc = p.toolCall.locations?.find((l) => typeof l.path === "string")?.path;
  if (loc && out.file_path === undefined && out.path === undefined) out.file_path = loc;
  if (p.toolCall.title && out.command === undefined && p.toolCall.kind === "execute")
    out.command = p.toolCall.title;
  return out;
}

function pickOption(opts: PermissionOption[], allow: boolean): PermissionOption | undefined {
  const order = allow ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const k of order) {
    const o = opts.find((x) => x.kind === k);
    if (o) return o;
  }
  return undefined;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

export class AcpExecutor extends AdapterWakeRunner {
  readonly tier = 3;

  protected async runTurn(t: TurnInput): Promise<TurnResult> {
    const { spec } = this.o;
    const started = Date.now();
    const stderrChunks: string[] = [];
    let cancelled = false;
    let timedOut = false;

    const bearer = `Bearer ${t.token}`;
    const set: Record<string, string> = {};
    const vars = {
      workdir: t.workdir,
      session_dir: t.sessionDir,
      run_dir: t.runDir,
      managed_home: t.managedHome,
      env: this.env,
    };
    for (const [k, v] of Object.entries(spec.env.set)) set[k] = expand(v, vars);
    Object.assign(set, t.runEnv ?? {});
    const env = adapterEnv(spec, this.env, t.confine, set);
    const wrapped = t.wrap(
      t.resolvedBin,
      spec.acp_args.map((a) => expand(a, vars)),
    );

    const failed = (error: string, extra: Partial<TurnResult> = {}): TurnResult => ({
      exitCode: 1,
      timedOut,
      cancelled,
      parsed: { failed: true, error },
      ourError: error,
      stderrTail: stderrChunks.join(""),
      resumed: false,
      durationMs: Date.now() - started,
      ...extra,
    });

    const child = spawn(wrapped.command, wrapped.args, {
      cwd: t.workdir,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    const pid = child.pid;
    trackGroup(pid);
    let spawnError: string | undefined;
    child.on("error", (e) => (spawnError = e.message));
    child.stderr.on("data", (b: Buffer) => {
      stderrChunks.push(b.toString("utf8"));
      if (stderrChunks.length > 200) stderrChunks.shift();
    });
    const exited = new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)));
    let over = false;
    const pending = new Set<NodeJS.Timeout>();
    const later = (fn: () => void, ms: number): void => {
      if (over) return;
      const h = setTimeout(() => {
        pending.delete(h);
        if (!over) fn();
      }, ms);
      h.unref();
      pending.add(h);
    };
    const killAll = (graceMs?: number): void => {
      if (pid === undefined || over) return;
      killGroup(pid, "SIGTERM");
      later(
        () => groupAlive(pid) && killGroup(pid, "SIGKILL"),
        graceMs ?? this.o.killGraceMs ?? 3000,
      );
    };

    let sessionId = "";
    let usage: TokenUsage | undefined;
    const acp = "stop" in t.mapper ? (t.mapper as ReturnType<typeof acpMapper>) : undefined;
    const peer = new JsonRpcPeer(child.stdout, child.stdin, {
      onNotification: (method, params) => {
        if (method !== "session/update") return;
        const u = (params as { update?: Record<string, unknown> } | undefined)?.update;
        if (acp && u)
          t.progress(
            acp.update(
              typeof u.sessionUpdate === "string" ? u.sessionUpdate : undefined,
              typeof u.title === "string" ? u.title : undefined,
            ),
          );
        if (u?.sessionUpdate === "usage_update") {
          const cost = (u.cost as { amount?: unknown } | undefined)?.amount;
          usage = { ...usage, ...(num(cost) !== undefined ? { cost_usd: num(cost) } : {}) };
        }
      },
      onRequest: async (method, params) => {
        if (method === "session/request_permission") {
          const r = await this.permission(t, params as PermissionParams);
          if (acp) t.progress(runStatus("working"));
          return r;
        }
        throw new RpcError(-32601, `method not supported: ${method}`);
      },
    });

    t.setCancel((forceMs) => {
      cancelled = true;
      if (sessionId) peer.notify("session/cancel", { sessionId });
      if (forceMs !== undefined) killAll(forceMs);
      else later(killAll, 1500);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (sessionId) peer.notify("session/cancel", { sessionId });
      later(killAll, 1500);
    }, t.timeoutMs);

    let resumed = false;
    try {
      const init = await peer.request<{
        agentCapabilities?: {
          loadSession?: boolean;
          mcpCapabilities?: { http?: boolean; sse?: boolean };
          sessionCapabilities?: { resume?: unknown };
        };
        authMethods?: Array<{ id?: string }>;
      }>(
        "initialize",
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: "baoboo-daemon", title: "Baoboo", version: "0" },
        },
        60_000,
      );
      const caps = init.agentCapabilities ?? {};
      if (spec.acp_auth_method && (init.authMethods ?? []).length > 0)
        await peer.request("authenticate", { methodId: spec.acp_auth_method }, 60_000);
      if (spec.mcp.mode === "acp" && caps.mcpCapabilities?.http === false)
        return failed(
          `${spec.name} does not accept HTTP MCP servers over ACP, so it cannot reach Baoboo`,
        );

      const mcpServers = [
        {
          type: "http",
          name: MCP_SERVER_NAME,
          url: t.mcpUrl,
          headers: [{ name: "Authorization", value: bearer }],
        },
      ];
      const base = { cwd: t.workdir, mcpServers };
      if (t.resumeId && (caps.loadSession || caps.sessionCapabilities?.resume)) {
        try {
          if (caps.loadSession)
            await peer.request("session/load", { sessionId: t.resumeId, ...base }, 120_000);
          else await peer.request("session/resume", { sessionId: t.resumeId, ...base }, 120_000);
          sessionId = t.resumeId;
          resumed = true;
        } catch (e) {
          this.log.warn("acp session could not be resumed; starting a new one", {
            error: String(e),
          });
          this.o.runtime.store.deleteSession(t.wake.conversation_id);
        }
      }
      if (!sessionId) {
        const r = await peer.request<{ sessionId?: string }>("session/new", base, 120_000);
        if (!r.sessionId) return failed("session/new returned no sessionId");
        sessionId = r.sessionId;
      }

      const prompt = await t.prompt(resumed);
      const res = await peer.request<{ stopReason?: string; usage?: Record<string, unknown> }>(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: prompt }],
        },
        runBoundMs(t.timeoutMs + 1500, this.o.killGraceMs),
      );
      const ru = res.usage;
      if (ru)
        usage = {
          ...usage,
          input_tokens: num(ru.inputTokens),
          output_tokens: num(ru.outputTokens),
          cached_input_tokens: num(ru.cachedReadTokens),
          reasoning_tokens: num(ru.thoughtTokens),
        };
      const stop = res.stopReason ?? "end_turn";
      acp?.stop(stop);
      const bad = stop === "refusal" || stop === "max_tokens" || stop === "max_turn_requests";
      const parsed: ParsedRun = {
        sessionId,
        failed: bad,
        ...(bad ? { error: `agent stopped: ${stop}` } : {}),
        usage,
      };
      return {
        exitCode: bad ? 1 : 0,
        timedOut,
        cancelled: cancelled || (stop === "cancelled" && !timedOut),
        parsed,
        stderrTail: stderrChunks.join(""),
        sessionId: bad ? undefined : sessionId,
        resumed,
        durationMs: Date.now() - started,
      };
    } catch (e) {
      const msg = spawnError
        ? `cannot start ${spec.name}: ${spawnError}`
        : e instanceof Error
          ? e.message
          : String(e);
      const r = failed(msg.slice(0, 300), { spawnError, resumed });
      if (!spawnError) delete r.ourError;
      return r;
    } finally {
      clearTimeout(timer);
      peer.close();
      if (pid !== undefined && groupAlive(pid)) {
        killGroup(pid, "SIGTERM");
        await Promise.race([exited, sleep(this.o.killGraceMs ?? 3000)]);
        if (groupAlive(pid)) killGroup(pid, "SIGKILL");
      }
      over = true;
      untrackGroup(pid);
      for (const h of pending) clearTimeout(h);
      pending.clear();
    }
  }

  private async permission(t: TurnInput, p: PermissionParams): Promise<unknown> {
    const choose = (allow: boolean): unknown => {
      const o = pickOption(p.options ?? [], allow);
      return o
        ? { outcome: { outcome: "selected", optionId: o.optionId } }
        : { outcome: { outcome: "cancelled" } };
    };
    const kind = p.toolCall.kind;
    if (isBaobooTool(p.toolCall.title, p.toolCall.rawInput, kind, p.toolCall.locations))
      return choose(true);
    const input = permissionInput(p);
    const hasPath = typeof input.file_path === "string" || typeof input.path === "string";
    if ((kind === "think" || kind === "search") && !hasPath) return choose(true);
    if (
      kind === "execute" &&
      t.execPolicy === "allow" &&
      (t.decision.sandbox === "seatbelt" || t.decision.sandbox === "bwrap")
    )
      return choose(true);
    t.progress(runStatus("waiting_for_owner", "session_permission"));
    const v = await t.approve({ tool_name: acpToolName(kind), input });
    return choose(v.behavior === "allow");
  }
}

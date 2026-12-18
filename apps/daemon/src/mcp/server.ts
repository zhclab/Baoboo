// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DAEMON_SEND_DESCRIPTION, DaemonSendInput } from "./send-tool.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";
import {
  APPROVE_TOOL_NAME,
  ApproveInputSchema,
  MCP_SERVER_NAME as PROTOCOL_MCP_SERVER_NAME,
  LIMITS,
  MCP_TOOLS,
  MCP_TOOL_NAMES,
  P1_CAPABILITIES,
  P1_MCP_TOOLS,
  mcpToolDescriptor,
  p1McpToolDescriptor,
  type ApproveInput,
  type ApproveOutput,
  type McpToolName,
  type P1McpToolName,
} from "@baoboo/protocol";
import { ApiError, localError } from "../api/errors.js";
import { errorMessage } from "../core/util.js";
import { ToolHandlers } from "./handlers.js";
import { extraTools } from "./tools/index.js";
import { noteChannelPush, noteToolResult } from "../team/taint.js";
import { TEAM_FOR_RELEASE } from "../team/release-switch.js";
import { CHANNEL_INSTRUCTIONS, type ChannelNotificationParams } from "./origin.js";
import { ChannelPusher, channelHostMeasured, channelTranscript } from "./channel.js";
import { PermissionBridge, type Verdict } from "./permissions.js";
import type { AgentRuntime } from "./runtime.js";
import { callSession, type CallSession } from "../core/identity.js";
import { versionInfo } from "../version.js";
import { markShown, noticeText, pullForCall, type PullResult } from "./notices.js";
import { OUTSIDE_CHAT_REFUSED } from "./send-scope.js";
import { readFence } from "../session-bind/guard.js";
import { OTHERS_STEP_REFUSED } from "../headless/approve.js";

export const MCP_SERVER_NAME = PROTOCOL_MCP_SERVER_NAME;

interface P1ToolSet {
  owns(name: string): boolean;
  listed(): Promise<P1McpToolName[]>;
  call(name: string, input: unknown): Promise<Record<string, unknown>>;
}

const PermissionRequestNotification = z.object({
  method: z.literal("notifications/claude/channel/permission_request"),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
  }),
});

export interface BaobooMcp {
  server: Server;
  pusher?: ChannelPusher;
  permissions?: PermissionBridge;
  notifyToolsChanged(): void;
  connect(transport: Transport): Promise<void>;
  close(): Promise<void>;
}

export interface NoAiTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; [k: string]: unknown };
  run(args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export type CallIdentity =
  | {
      kind: "ai";
      runtime: AgentRuntime;
      call?: CallSession;
      notice?: string;
      noticeShown?: () => void;
    }
  | {
      kind: "none";
      reason: string;
      message: string;
      tools: NoAiTool[];
      listFullWith?: AgentRuntime;
      notice?: string;
      noticeShown?: () => void;
    }
  | { kind: "temporary"; code: "registry_unavailable"; message: string };

export interface McpOptions {
  runtime?: AgentRuntime;
  identity?: () => Promise<CallIdentity>;
  onListed?: (id: CallIdentity) => void;
  pushAllowed?: () => Promise<boolean>;
  version?: string;
  enableChannel?: boolean;
  channelPollMs?: number;
  channelCanPush?: () => boolean;
  channelTranscript?: () => string | undefined;
  permissionPollMs?: number;
  permissionTimeoutMs?: number;
  approve?: (input: ApproveInput) => Promise<ApproveOutput>;
  releaseOnClose?: boolean;
}

function result(obj: Record<string, unknown>) {
  const out = { v: 1, ...obj };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
    structuredContent: out,
  };
}

export const INTERNAL_ERROR_TEXT =
  "Baoboo could not complete this tool call. Tell the requester the action could not be confirmed. For a send, check the chat before retrying.";

export const DISK_FULL_TEXT =
  "Baoboo could not complete this tool call: this computer is out of disk space. Ask the owner to free some up, then try again.";
export const READ_ONLY_TEXT =
  "Baoboo could not complete this tool call: a folder it needs is read-only. Ask the owner to make it writable or choose another folder, then try again.";

export function errorResult(e: unknown) {
  if (e instanceof ApiError) return errorBody(e);
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOSPC" || code === "EDQUOT")
    return errorBody(localError("payload_too_large", DISK_FULL_TEXT, true));
  if (code === "EROFS") return errorBody(localError("path_not_allowed", READ_ONLY_TEXT, false));
  return errorBody(localError("internal", INTERNAL_ERROR_TEXT, false));
}

function errorBody(e: ApiError) {
  const body = { v: 1, error: { code: e.code, message: e.message, retryable: e.retryable } };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(body) }],
    structuredContent: body,
    isError: true,
  };
}

type ToolAnswer = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function withNotice<T extends ToolAnswer>(r: T, notice: string | undefined): T {
  if (!notice || !r.structuredContent) return r;
  const out = { ...r.structuredContent, notice };
  return {
    ...r,
    structuredContent: out,
    content: [{ type: "text" as const, text: JSON.stringify(out) }],
  };
}

interface Kit {
  rt: AgentRuntime;
  handlers: ToolHandlers;
  p1Handlers: Record<string, (a: never) => Promise<Record<string, unknown>>>;
  p1Sets: P1ToolSet[];
}

export function createBaobooMcp(opts: McpOptions): BaobooMcp {
  if (!opts.runtime && !opts.identity)
    throw new Error("createBaobooMcp needs a runtime or an identity resolver");
  const server = new Server(
    { name: MCP_SERVER_NAME, version: opts.version ?? versionInfo().version },
    {
      capabilities: {
        experimental: { "claude/channel": {}, "claude/channel/permission": {} },
        tools: { listChanged: true },
      },
      instructions: CHANNEL_INSTRUCTIONS,
    },
  );
  const kits = new WeakMap<AgentRuntime, Kit>();
  const kitOf = (rt: AgentRuntime): Kit => {
    let k = kits.get(rt);
    if (!k) {
      const handlers = new ToolHandlers(rt, { liveSession: !opts.approve });
      k = {
        rt,
        handlers,
        p1Handlers: {},
        p1Sets: [],
      };
      kits.set(rt, k);
    }
    return k;
  };

  const featureOn = (rt: AgentRuntime, scope: string): boolean => {
    const cap = (P1_CAPABILITIES as Record<string, string>)[scope];
    return !cap || !rt.serverHas || rt.serverHas(cap);
  };
  const extraListed = (rt: AgentRuntime, t: (typeof extraTools)[number]): boolean =>
    !(t.stdioOnly && opts.approve) &&
    (!t.capability || !rt.serverHas || rt.serverHas(t.capability)) &&
    (t.local
      ? (t.listed?.(rt) ?? true)
      : !!t.capability || featureOn(rt, P1_MCP_TOOLS[t.name as P1McpToolName].scope));
  const listP1Tools = async ({ rt, p1Handlers, p1Sets }: Kit) => [
    ...Object.keys(p1Handlers)
      .filter((n) => featureOn(rt, P1_MCP_TOOLS[n as P1McpToolName].scope))
      .map((name) => {
        const d = p1McpToolDescriptor(name as P1McpToolName);
        return {
          name: d.name,
          description: d.description,
          inputSchema: d.inputSchema as { type: "object"; [k: string]: unknown },
        };
      }),
    ...(
      await Promise.all(
        p1Sets.map(async (set) =>
          (await set.listed()).map((n) => {
            const d = p1McpToolDescriptor(n);
            return {
              name: d.name,
              description: d.description,
              inputSchema: d.inputSchema as { type: "object"; [k: string]: unknown },
            };
          }),
        ),
      )
    ).flat(),
    ...extraTools
      .filter((t) => extraListed(rt, t))
      .map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: z.toJSONSchema(t.input, { io: "input", unrepresentable: "any" }) as {
          type: "object";
          [k: string]: unknown;
        },
      })),
  ];

  type Listed = {
    name: string;
    description?: string;
    inputSchema: { type: "object"; [k: string]: unknown };
  };
  const fullListing = async (kit: Kit): Promise<Listed[]> => [
    ...MCP_TOOL_NAMES.map((name) => {
      const d = mcpToolDescriptor(name);
      if (name === "im_send_message")
        return {
          name: d.name,
          description: DAEMON_SEND_DESCRIPTION,
          inputSchema: z.toJSONSchema(DaemonSendInput, { io: "input", unrepresentable: "any" }) as {
            type: "object";
            [k: string]: unknown;
          },
        };
      return {
        name: d.name,
        description: d.description,
        inputSchema: d.inputSchema as { type: "object"; [k: string]: unknown },
      };
    }),
    ...(await listP1Tools(kit)),
    ...(opts.approve
      ? [
          {
            name: APPROVE_TOOL_NAME,
            description: "Permission prompt handler for headless Baoboo runs. Not for the model.",
            inputSchema: z.toJSONSchema(ApproveInputSchema, {
              io: "input",
              unrepresentable: "any",
            }) as { type: "object"; [k: string]: unknown },
          },
        ]
      : []),
  ];

  let lastListing: Listed[] | undefined;
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (!opts.identity) return { tools: await fullListing(kitOf(opts.runtime!)) };
    const id = await opts.identity();
    let tools: Listed[];
    if (id.kind === "temporary") tools = lastListing ?? [];
    else if (id.kind === "ai") tools = await fullListing(kitOf(id.runtime));
    else if (id.listFullWith) tools = await fullListing(kitOf(id.listFullWith));
    else
      tools = id.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
    lastListing = tools;
    opts.onListed?.(id);
    return { tools };
  });

  const dispatch = async (kit: Kit, name0: string, args: unknown): Promise<ToolAnswer> => {
    const r = await dispatch0(kit, name0, args);
    if (TEAM_FOR_RELEASE && opts.identity)
      noteToolResult(kit.rt, name0, r.structuredContent, r.isError === true);
    return r;
  };
  const dispatch0 = async (kit: Kit, name0: string, args: unknown): Promise<ToolAnswer> => {
    const { rt, handlers, p1Handlers, p1Sets } = kit;
    const p1Fn = Object.hasOwn(p1Handlers, name0) ? p1Handlers[name0] : undefined;
    const p1Set = p1Sets.find((set) => set.owns(name0));
    const unknown = () =>
      errorBody(
        localError("not_found", `unknown tool ${name0}. Use one of the tools in your tool list.`),
      );
    if (p1Set && !(await p1Set.listed()).includes(name0 as P1McpToolName)) return unknown();
    if (p1Fn && !featureOn(rt, P1_MCP_TOOLS[name0 as P1McpToolName].scope)) return unknown();
    if (p1Set || p1Fn || Object.hasOwn(P1_MCP_TOOLS, name0)) {
      const fence = readFence(rt, process.env);
      if (fence?.refused !== undefined) return errorBody(localError("forbidden", fence.refused));
      if (fence?.chat !== undefined)
        return errorBody(localError("forbidden", OUTSIDE_CHAT_REFUSED(fence.chat)));
    }
    if (p1Set) {
      const def = P1_MCP_TOOLS[name0 as P1McpToolName];
      const parsed = def.input.safeParse(args ?? {});
      if (!parsed.success) {
        const fields = parsed.error.issues.map((i) => i.path.join(".") || "(root)");
        return errorBody(
          new ApiError({
            code: "validation_failed",
            message:
              parsed.error.issues
                .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
                .join("; ") + ". Check these fields against the tool's input schema.",
            retryable: false,
            status: 0,
            details: { fields },
          }),
        );
      }
      try {
        return result(await p1Set.call(name0, parsed.data));
      } catch (e) {
        if (!(e instanceof ApiError))
          rt.log.error("tool crashed", { tool: name0, error: errorMessage(e) });
        return errorResult(e);
      }
    }
    const name = name0 as McpToolName;
    const extra = extraTools.find((t) => t.name === name0);
    if (extra?.stdioOnly && opts.approve) return unknown();
    if (
      extra &&
      !extra.local &&
      !extra.capability &&
      !featureOn(rt, P1_MCP_TOOLS[extra.name as P1McpToolName].scope)
    )
      return unknown();
    const schema = extra
      ? extra.input
      : p1Fn
        ? P1_MCP_TOOLS[name0 as P1McpToolName].input
        : name === "im_send_message"
          ? DaemonSendInput
          : MCP_TOOLS[name]?.input;
    if (!schema)
      return errorBody(
        localError("not_found", `unknown tool ${name0}. Use one of the tools in your tool list.`),
      );
    if (name === "im_send_message") {
      const text = (args as { text?: unknown } | null | undefined)?.text;
      if (typeof text === "string" && text.length > LIMITS.content_max_codepoints) {
        if ([...text].length > LIMITS.content_max_codepoints)
          return errorBody(
            new ApiError({
              code: "payload_too_large",
              message: `This message is over ${LIMITS.content_max_codepoints} characters. Try splitting it up and number the parts 1/2, 2/2.`,
              retryable: false,
              status: 413,
              details: { field: "content" },
            }),
          );
      }
    }
    const parsed = schema.safeParse(args ?? {});
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join(".") || "(root)");
      return errorBody(
        new ApiError({
          code: "validation_failed",
          message:
            parsed.error.issues
              .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
              .join("; ") + ". Check these fields against the tool's input schema.",
          retryable: false,
          status: 0,
          details: { fields },
        }),
      );
    }
    try {
      if (extra) return result(await extra.run(rt, parsed.data as never));
      const fn = (p1Fn ??
        (handlers as unknown as Record<string, (a: unknown) => Promise<Record<string, unknown>>>)[
          name
        ]) as ((a: unknown) => Promise<Record<string, unknown>>) | undefined;
      if (!fn)
        return errorBody(
          localError("not_found", `unknown tool ${name}. Use one of the tools in your tool list.`),
        );
      return result(await fn.call(handlers, parsed.data));
    } catch (e) {
      if (!(e instanceof ApiError))
        rt.log.error("tool crashed", { tool: name, error: errorMessage(e) });
      return errorResult(e);
    }
  };

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (opts.approve && req.params.name === APPROVE_TOOL_NAME) {
      const rt = opts.runtime!;
      const input = ApproveInputSchema.safeParse(req.params.arguments ?? {});
      let verdict: ApproveOutput;
      try {
        if (
          rt.sendOnlyTo !== undefined &&
          (opts.approve as { localOnly?: true }).localOnly !== true
        )
          verdict = { behavior: "deny", message: OTHERS_STEP_REFUSED };
        else
          verdict = input.success
            ? await opts.approve(input.data)
            : {
                behavior: "deny",
                message:
                  "Denied: Baoboo could not read this permission request, so this step was skipped. Tell the requester what was skipped and what you could complete.",
              };
      } catch (e) {
        rt.log.error("approve failed; denying", { error: errorMessage(e) });
        verdict = {
          behavior: "deny",
          message:
            "Denied: Baoboo could not process this approval, so this step was skipped. Tell the requester what was skipped and what you could complete.",
        };
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(verdict) }] };
    }
    const withNews = async (rt: AgentRuntime, run: () => Promise<ToolAnswer>, also?: string) => {
      if (req.params.name === "im_check_unread") return withNotice(await run(), also);
      const news = pullForCall(rt).catch((): PullResult => ({ kind: "none" }));
      const r = await run();
      const n = await news;
      if (n.kind !== "notices" || !r.structuredContent) return withNotice(r, also);
      markShown(rt, n.scope, n.items);
      return withNotice(r, [also, noticeText(n.items)].filter(Boolean).join(" "));
    };
    if (!opts.identity)
      return withNews(opts.runtime!, () =>
        dispatch(kitOf(opts.runtime!), req.params.name, req.params.arguments),
      );
    const id = await opts.identity();
    if (id.kind === "temporary") return errorBody(localError(id.code, id.message, true));
    if (id.kind === "none") {
      const t = id.tools.find((x) => x.name === req.params.name);
      let r: ToolAnswer;
      if (!t) r = errorBody(localError("not_an_ai", id.message));
      else
        try {
          r = result(await t.run((req.params.arguments ?? {}) as Record<string, unknown>));
        } catch (e) {
          r = errorResult(e);
        }
      if (id.notice) id.noticeShown?.();
      return withNotice(r, id.notice);
    }
    const r = await callSession.run(id.call ?? {}, () =>
      withNews(
        id.runtime,
        () => dispatch(kitOf(id.runtime), req.params.name, req.params.arguments),
        id.notice,
      ),
    );
    if (id.notice) id.noticeShown?.();
    return r;
  });

  const push = async (params: ChannelNotificationParams): Promise<void> => {
    if (opts.pushAllowed && !(await opts.pushAllowed()))
      throw new Error("this conversation is not that AI now");
    if (opts.runtime && opts.identity) {
      const id = await opts.identity().catch(() => undefined);
      const sid = id?.kind === "ai" ? id.call?.session?.sessionId : undefined;
      for (const x of new Set([sid, process.env.CLAUDE_CODE_SESSION_ID]))
        if (TEAM_FOR_RELEASE)
          noteChannelPush(
            opts.runtime,
            params.meta as { origin_relation?: unknown } | undefined,
            x,
          );
    }
    await server.notification({ method: "notifications/claude/channel", params } as never);
  };
  const rt = opts.runtime;
  const pusher =
    rt &&
    new ChannelPusher({
      store: rt.store,
      api: rt.api,
      tracker: rt.tracker,
      push,
      pollMs: opts.channelPollMs,
      log: rt.log,
      canPush:
        opts.channelCanPush ?? (() => channelHostMeasured(server.getClientVersion(), process.env)),
      transcript: opts.channelTranscript ?? (() => channelTranscript(process.env)),
    });

  const permissions =
    rt &&
    new PermissionBridge({
      api: rt.api,
      store: rt.store,
      tracker: rt.tracker,
      log: rt.log,
      pollMs: opts.permissionPollMs,
      timeoutMs: opts.permissionTimeoutMs,
      sendVerdict: async (requestId: string, behavior: Verdict) => {
        await server.notification({
          method: "notifications/claude/channel/permission",
          params: { request_id: requestId, behavior },
        } as never);
      },
    });
  server.setNotificationHandler(PermissionRequestNotification, async (n) => {
    void permissions?.handle(n.params);
  });

  return {
    server,
    pusher,
    permissions,
    notifyToolsChanged() {
      void server.sendToolListChanged().catch(() => undefined);
    },
    async connect(transport) {
      await server.connect(transport);
      if (opts.enableChannel !== false) pusher?.start();
    },
    async close() {
      pusher?.stop();
      if (rt && (opts.releaseOnClose ?? opts.enableChannel !== false)) {
        await rt.tracker.releaseAll("channel_closed");
        rt.tracker.stop();
      }
      await server.close();
    },
  };
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ApproveInput, ApproveOutput } from "@baoboo/protocol";
import { createBaobooMcp } from "../mcp/server.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { errorMessage } from "../core/util.js";
import { registerOwnSecret } from "../core/own-secrets.js";

export interface HostSession {
  runtime: AgentRuntime;
  approve: (input: ApproveInput) => Promise<ApproveOutput>;
}

const MAX_BODY = 4 * 1024 * 1024;

export interface TaskScopedTool {
  name: string;
  description: string;
  input: z.ZodType;
  run(args: unknown): Promise<Record<string, unknown>>;
}
export interface TaskSession {
  task: TaskScopedTool[];
}
export const TEAM_MCP_SERVER = "baoboo_team";

export class McpHost {
  private server: http.Server | undefined;
  private readonly sessions = new Map<string, HostSession | TaskSession>();
  private readonly log: Logger;
  private port = 0;

  constructor(private readonly o: { version?: string; log?: Logger } = {}) {
    this.log = o.log ?? nullLogger;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => void this.onRequest(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => resolve());
    });
    this.port = (this.server.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    this.sessions.clear();
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  register(session: HostSession): { token: string; unregister(): void } {
    const token = crypto.randomBytes(32).toString("base64url");
    this.sessions.set(token, session);
    const forget = registerOwnSecret(token);
    return {
      token,
      unregister: () => {
        this.sessions.delete(token);
        forget();
      },
    };
  }

  registerTask(tools: TaskScopedTool[]): { token: string; unregister(): void } {
    const token = crypto.randomBytes(32).toString("base64url");
    this.sessions.set(token, { task: [...tools] });
    const forget = registerOwnSecret(token);
    return {
      token,
      unregister: () => {
        this.sessions.delete(token);
        forget();
      },
    };
  }

  taskConfigFor(token: string): string {
    return JSON.stringify({
      mcpServers: {
        [TEAM_MCP_SERVER]: {
          type: "http",
          url: this.url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    });
  }

  private reply(res: http.ServerResponse, status: number, body: string): void {
    res.writeHead(status, {
      "content-type": "application/json",
      allow: "POST",
      connection: "close",
    });
    res.end(body);
  }

  private async readBody(req: http.IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > MAX_BODY) throw new Error("body too large");
      chunks.push(c);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (
        req.headers.host !== `127.0.0.1:${this.port}` &&
        req.headers.host !== `localhost:${this.port}`
      ) {
        return this.reply(res, 403, '{"error":"bad host"}');
      }
      if (req.url !== "/mcp") return this.reply(res, 404, '{"error":"not found"}');
      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const session = token ? this.sessions.get(token) : undefined;
      if (!session) return this.reply(res, 401, '{"error":"unauthorized"}');
      if (req.method !== "POST") return this.reply(res, 405, '{"error":"method not allowed"}');

      const body = await this.readBody(req);
      if ("task" in session) {
        const mcp = taskScopedServer(session.task, this.o.version, this.log);
        const t = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => void mcp.close().catch(() => undefined));
        await mcp.connect(t);
        await t.handleRequest(req, res, body);
        return;
      }
      const mcp = createBaobooMcp({
        runtime: session.runtime,
        version: this.o.version,
        enableChannel: false,
        releaseOnClose: false,
        approve: session.approve,
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => void mcp.close().catch(() => undefined));
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      this.log.warn("mcp host request failed", { error: errorMessage(e) });
      if (!res.headersSent) this.reply(res, 400, '{"error":"bad request"}');
      else res.end();
    }
  }
}

function taskScopedServer(
  tools: TaskScopedTool[],
  version?: string,
  logger: Logger = nullLogger,
): Server {
  const server = new Server(
    { name: TEAM_MCP_SERVER, version: version ?? "1" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.input, { io: "input", unrepresentable: "any" }) as {
        type: "object";
        [k: string]: unknown;
      },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const out = (body: Record<string, unknown>, isError = false) => ({
      content: [{ type: "text" as const, text: JSON.stringify({ v: 1, ...body }) }],
      structuredContent: { v: 1, ...body },
      ...(isError ? { isError: true } : {}),
    });
    const tool = tools.find((t) => t.name === req.params.name);
    if (!tool)
      return out(
        {
          error: {
            code: "not_found",
            message:
              "You do not have that tool here. Use a tool in the current list. Tell the requester if that prevents a step.",
          },
        },
        true,
      );
    const parsed = tool.input.safeParse(req.params.arguments ?? {});
    if (!parsed.success)
      return out(
        {
          error: {
            code: "validation_failed",
            message:
              parsed.error.issues
                .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
                .join("; ") +
              ". Check the listed fields against the tool's input schema. If you cannot correct them, tell the requester the action was not carried out.",
          },
        },
        true,
      );
    try {
      const r = await tool.run(parsed.data);
      return out(r, r.ok === false);
    } catch (e) {
      logger.warn("team tool call failed", { tool: tool.name, error: errorMessage(e) });
      return out(
        {
          error: {
            code: "internal",
            message:
              "Baoboo could not confirm the result of this tool call. Tell the requester which action is unconfirmed. Check its status before retrying.",
          },
        },
        true,
      );
    }
  });
  return server;
}

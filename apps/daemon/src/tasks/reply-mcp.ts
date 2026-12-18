// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { errorMessage } from "../core/util.js";
import { registerOwnSecret } from "../core/own-secrets.js";

export const TASK_MCP_SERVER = "baoboo_task";
export const TASK_REPLY_TOOL = "reply";
export const TASK_LIST_TOOL = "list_folder";
export const TASK_LIST_TOOL_FULL = `mcp__${TASK_MCP_SERVER}__${TASK_LIST_TOOL}`;
export const TASK_REPLY_TOOL_FULL = `mcp__${TASK_MCP_SERVER}__${TASK_REPLY_TOOL}`;
const MAX_BODY = 1024 * 1024;
export const REPLY_MAX_CHARS = 30_000;

export type ReplyOutcome =
  { ok: true; messageId: string | null; note?: string } | { ok: false; why: string };

export interface TaskReplySession {
  post(text: string): Promise<ReplyOutcome>;
  listFolder?(path: unknown): Promise<{ ok: true; text: string } | { ok: false; why: string }>;
  verifyCaller?(remotePort: number, serverPort: number): Promise<boolean>;
}

export class TaskReplyHost {
  private server: http.Server | undefined;
  private readonly sessions = new Map<string, TaskReplySession>();
  private port = 0;
  private readonly log: Logger;

  constructor(o: { log?: Logger } = {}) {
    this.log = o.log ?? nullLogger;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  private starting: Promise<void> | undefined;

  async start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const server = http.createServer((req, res) => void this.onRequest(req, res));
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      this.server = server;
      this.port = (server.address() as { port: number }).port;
    })();
    try {
      await this.starting;
    } catch (err) {
      this.starting = undefined;
      throw err;
    }
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => undefined);
    const s = this.server;
    this.server = undefined;
    this.starting = undefined;
    this.sessions.clear();
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  register(session: TaskReplySession): { token: string; unregister(): void } {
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

  configFor(token: string): string {
    return JSON.stringify({
      mcpServers: {
        [TASK_MCP_SERVER]: {
          type: "http",
          url: this.url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    });
  }

  private send(res: http.ServerResponse, status: number, body: string): void {
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(body);
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (
        req.headers.host !== `127.0.0.1:${this.port}` &&
        req.headers.host !== `localhost:${this.port}`
      )
        return this.send(res, 403, '{"error":"bad host"}');
      if (req.url !== "/mcp" || req.method !== "POST")
        return this.send(res, 404, '{"error":"not found"}');
      const auth = req.headers.authorization ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const session = token ? this.sessions.get(token) : undefined;
      if (!session) return this.send(res, 401, '{"error":"unauthorized"}');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req as AsyncIterable<Buffer>) {
        size += c.length;
        if (size > MAX_BODY) return this.send(res, 413, '{"error":"too large"}');
        chunks.push(c);
      }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const mcp = taskServer(session, req.socket.remotePort ?? 0, this.port);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => void mcp.close().catch(() => undefined));
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      this.log.warn("task reply host request failed", { error: errorMessage(e) });
      if (!res.headersSent) this.send(res, 400, '{"error":"bad request"}');
      else res.end();
    }
  }
}

function taskServer(session: TaskReplySession, remotePort: number, serverPort: number): Server {
  const server = new Server(
    { name: TASK_MCP_SERVER, version: "1" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      ...(session.listFolder
        ? [
            {
              name: TASK_LIST_TOOL,
              description:
                "List the files and folders in ONE folder of this project: name, kind (file or folder), size in bytes and last-changed time, newest first. Use it for 'what is in this folder', 'list the folders', 'how big is X', 'what changed lately'. Use path \".\" for the top folder, or a folder such as \"src\". Secret files and the .git folder are not shown. Answer the person yourself from this list; do not send them to the owner for it.",
              inputSchema: {
                type: "object",
                properties: {
                  path: {
                    type: "string",
                    description:
                      "Folder inside the project, relative to it. Default: the top folder.",
                  },
                },
                additionalProperties: false,
              },
            },
          ]
        : []),
      {
        name: TASK_REPLY_TOOL,
        description: `Give your complete answer to this request in the "text" field, at most ${REPLY_MAX_CHARS} UTF-16 code units: if it would be longer, give the most useful part and say that you shortened it. After the run, Baoboo checks the last complete answer and tries to post it to the chat the request came from; in a group, members who can read that chat may see it. Put the chat answer in this tool; other narration stays in the run (Sandbox outbox files are sent separately). To revise, call it again with the whole new answer.`,
        inputSchema: {
          type: "object",
          properties: { text: { type: "string", description: "Your answer, plain text." } },
          required: ["text"],
          additionalProperties: false,
        },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const fail = (t: string) => ({ isError: true, content: [{ type: "text" as const, text: t }] });
    if (req.params.name === TASK_LIST_TOOL && session.listFolder) {
      if (
        session.verifyCaller &&
        !(await session.verifyCaller(remotePort, serverPort).catch(() => false))
      )
        return fail("Baoboo could not verify this run, so it did not list the folder.");
      const arg = (req.params.arguments as { path?: unknown } | undefined)?.path;
      const r = await session
        .listFolder(arg)
        .catch(() => ({ ok: false as const, why: "the folder could not be listed." }));
      return r.ok
        ? { content: [{ type: "text" as const, text: r.text }] }
        : fail(`Not listed: ${r.why}`);
    }
    if (req.params.name !== TASK_REPLY_TOOL)
      return fail(`Unknown tool. Give your answer with the ${TASK_REPLY_TOOL} tool.`);
    const text = (req.params.arguments as { text?: unknown } | undefined)?.text;
    if (typeof text !== "string" || text.trim().length === 0)
      return fail(
        `Not saved: the answer was empty. Call ${TASK_REPLY_TOOL} again with your answer in "text".`,
      );
    if (text.length > REPLY_MAX_CHARS)
      return fail(
        `Not sent: this answer is ${text.length} UTF-16 code units and at most ${REPLY_MAX_CHARS} fit. Shorten it to the most useful part, say at its end that you shortened it, and call reply with the whole answer.`,
      );
    if (
      session.verifyCaller &&
      !(await session.verifyCaller(remotePort, serverPort).catch(() => false))
    )
      return fail(
        "Not sent: Baoboo refused the reply because it could not verify this run. Leave the answer unsent.",
      );
    const r = await session.post(text);
    return r.ok
      ? { content: [{ type: "text" as const, text: r.note ?? "Sent." }] }
      : fail(`Not sent: ${r.why}`);
  });
  return server;
}

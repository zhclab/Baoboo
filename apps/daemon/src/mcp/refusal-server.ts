// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import { MCP_SERVER_NAME } from "./server.js";

export const REFUSAL_TOOL = "baoboo_status";

export async function serveRefusal(
  sentence: string,
  transport?: Transport,
): Promise<() => Promise<void>> {
  const server = new Server(
    { name: MCP_SERVER_NAME, version: CLIENT_VERSION },
    {
      capabilities: { tools: {} },
      instructions: `Baoboo's regular tools could not start on this computer. Tell the person exactly this: ${sentence}`,
    },
  );
  const answer = { content: [{ type: "text" as const, text: sentence }], isError: true };
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: REFUSAL_TOOL,
        description:
          "Show why Baoboo's regular tools could not start on this computer and what the person can do.",
        inputSchema: { type: "object" as const, properties: {} },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, () => answer);
  await server.connect(transport ?? new StdioServerTransport());
  return () => server.close();
}

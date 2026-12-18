// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const OTHERS_RUN_ENV = "BAOBOO_OTHERS_RUN";

export const OTHERS_RUN_NO_TOOLS =
  "Not available: this run answers someone other than the owner, so these tools are off here. Use the baoboo tools this run was given.";

export function othersRunMarked(env: NodeJS.ProcessEnv): boolean {
  return env[OTHERS_RUN_ENV] !== undefined;
}

export function othersRunServer(version: string): Server {
  const server = new Server({ name: "baoboo", version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({
    isError: true,
    content: [{ type: "text" as const, text: OTHERS_RUN_NO_TOOLS }],
  }));
  return server;
}

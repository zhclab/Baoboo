// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { TEAM_FILES } from "@baoboo/protocol";
import type { AgentRuntime } from "../mcp/runtime.js";
import type { ExtraTool } from "../mcp/tools/types.js";
import { OFFLINE_MESSAGE, teamLink } from "./link.js";
import { HandoverArgsSchema, ResultArgsSchema } from "./ipc.js";
import {
  HANDOVER_DESCRIPTION,
  RESULT_DESCRIPTION,
  TEAM_HANDOVER_TOOL,
  TEAM_RESULT_TOOL,
} from "./task-tools.js";

export { OFFLINE_MESSAGE };

const homeOf = (storeFile: string): string => path.dirname(path.dirname(path.dirname(storeFile)));

const viaRunner = (
  home: string,
  cmd: "team_handover" | "team_result",
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> => teamLink(home).request(cmd, args, timeoutMs);

export function inATeam(rt: AgentRuntime): boolean {
  try {
    return fs.existsSync(path.join(path.dirname(rt.store.file), "grants", TEAM_FILES.doc));
  } catch {
    return false;
  }
}

export const teamSessionTools: ExtraTool[] = [
  {
    name: TEAM_HANDOVER_TOOL,
    description: HANDOVER_DESCRIPTION,
    input: HandoverArgsSchema,
    stdioOnly: true,
    local: true,
    listed: inATeam,
    run: async (rt, args: { to: string; text: string }) =>
      viaRunner(homeOf(rt.store.file), "team_handover", { to: args.to, text: args.text }, 20_000),
  },
  {
    name: TEAM_RESULT_TOOL,
    description: RESULT_DESCRIPTION,
    input: ResultArgsSchema,
    stdioOnly: true,
    local: true,
    listed: inATeam,
    run: async (rt, args: { task_id: string; wait_s?: number }) =>
      viaRunner(
        homeOf(rt.store.file),
        "team_result",
        { task_id: args.task_id, ...(args.wait_s !== undefined ? { wait_s: args.wait_s } : {}) },
        (args.wait_s ?? 0) * 1000 + 15_000,
      ),
  },
];

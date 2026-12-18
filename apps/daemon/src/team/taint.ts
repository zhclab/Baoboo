// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AgentRuntime } from "../mcp/runtime.js";
import { callSession } from "../core/identity.js";
import { recordSessionTaint, teamLink } from "./link.js";
import path from "node:path";

const LOCAL_ONLY = new Set(["im_team_handover", "im_team_result", "im_binding_status"]);

export function bringsOthersText(
  tool: string,
  result: unknown,
  who?: { owner?: string | undefined; self: string },
): boolean {
  void who;
  if (LOCAL_ONLY.has(tool)) return false;
  if (tool !== "im_get_messages") return true;
  const msgs = (result as { messages?: unknown } | null)?.messages;
  return !Array.isArray(msgs) || msgs.length > 0;
}

export function noteToolResult(
  rt: AgentRuntime,
  tool: string,
  result: unknown,
  isError: boolean,
): void {
  try {
    if (isError) return;
    const sessionId = callSession.getStore()?.session?.sessionId;
    if (!sessionId) return;
    if (!bringsOthersText(tool, result)) return;
    recordSessionTaint(rt.store, sessionId, "others_text");
    const home = path.dirname(path.dirname(path.dirname(rt.store.file)));
    void teamLink(home).request("team_taint", {}, 5000);
  } catch {
  }
}

export function noteChannelPush(
  rt: AgentRuntime,
  meta: { origin_relation?: unknown } | undefined,
  sessionId: string | undefined,
): void {
  try {
    void meta;
    if (!sessionId) return;
    recordSessionTaint(rt.store, sessionId, "others_text");
  } catch {
  }
}

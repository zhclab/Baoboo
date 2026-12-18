// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import type { Store } from "../core/store.js";
import { rootPath, type RootSpec } from "../core/path-identity.js";

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set([
  "Read",
  "Grep",
  "Glob",
  "LS",
  "NotebookRead",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  "ToolSearch",
]);

interface StreamLine {
  type?: string;
  message?: {
    content?: Array<{
      type?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
      tool_use_id?: string;
      is_error?: boolean;
    }>;
  };
}

function parse(line: string): StreamLine | undefined {
  try {
    const j = JSON.parse(line) as StreamLine | null;
    return j ?? undefined;
  } catch {
    return undefined;
  }
}

const toolUses = (j: StreamLine | undefined) =>
  j?.type === "assistant" && Array.isArray(j.message?.content)
    ? j.message.content.filter((c) => c?.type === "tool_use" && !!c.name)
    : [];

export function writesInLine(line: string): Array<{ tool: string; path: string; id?: string }> {
  if (!line.includes("tool_use")) return [];
  const out: Array<{ tool: string; path: string; id?: string }> = [];
  for (const c of toolUses(parse(line))) {
    if (!WRITE_TOOLS.has(c.name!)) continue;
    const p = c.input?.file_path ?? c.input?.notebook_path;
    if (typeof p === "string" && p.length > 0 && p.length < 4096)
      out.push({ tool: c.name!, path: p, ...(c.id ? { id: c.id } : {}) });
  }
  return out;
}

function realOf(abs: string): string {
  try {
    return fs.realpathSync.native(abs);
  } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realOf(up), path.basename(abs));
  }
}

export function fileRecorder(
  store: Store,
  wakeId: string,
  cwd: string,
  roots: readonly RootSpec[] | undefined,
) {
  const rs = (roots && roots.length > 0 ? roots : [cwd]).map((r) => realOf(rootPath(r)));
  const inside = (abs: string): boolean =>
    rs.some((r) => {
      const rel = path.relative(r, abs);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    });
  const pending = new Map<string, { tool: string; path: string }>();
  let ended = false;
  let unseen = false;
  const record = (line: string): void => {
    const j = parse(line);
    if (!j) return;
    if (j.type === "result") ended = true;
    if (j.type === "system") ended = false;
    if (j.type === "assistant") {
      for (const c of toolUses(j))
        if (!WRITE_TOOLS.has(c.name!) && !READ_TOOLS.has(c.name!) && !/^mcp__baoboo/.test(c.name!))
          unseen = true;
      for (const w of writesInLine(line)) {
        if (w.id) pending.set(w.id, { tool: w.tool, path: w.path });
        else unseen = true;
      }
      return;
    }
    if (j.type !== "user" || !Array.isArray(j.message?.content)) return;
    for (const c of j.message.content) {
      const w = c?.type === "tool_result" ? pending.get(c.tool_use_id ?? "") : undefined;
      if (!w) continue;
      pending.delete(c.tool_use_id!);
      if (c.is_error === true) continue;
      const abs = realOf(path.resolve(cwd, w.path));
      if (!inside(abs)) {
        unseen = true;
        continue;
      }
      try {
        store.recordWakeFile(wakeId, abs, w.tool);
      } catch {
        unseen = true;
      }
    }
  };
  return Object.assign(record, {
    complete: (): boolean => ended && !unseen && pending.size === 0,
  });
}

export function senderOf(
  trigger:
    { sender: { id: string; handle?: string | null; display_name?: string | null } } | undefined,
  othersRun: boolean,
): { actorId: string; baobooId?: string; name?: string } | undefined {
  if (!othersRun || !trigger) return undefined;
  const s = trigger.sender;
  return {
    actorId: s.id,
    ...(s.handle ? { baobooId: s.handle } : {}),
    ...(s.display_name ? { name: s.display_name } : {}),
  };
}

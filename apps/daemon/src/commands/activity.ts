// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { formatBaobooId } from "@baoboo/protocol";
import { ConfigStore } from "../core/config.js";
import { buildAgentContext } from "../core/agent-context.js";
import {
  describeRun,
  friendDay,
  friendDayLine,
  recentRuns,
  senderLabel,
  withFiles,
} from "../status/local.js";
import { errorMessage, oneLine } from "../core/util.js";

export const ACTIVITY_DEFAULT_LIMIT = 20;
export const ACTIVITY_MAX_LIMIT = 200;
const FILES_SHOWN = 5;
export const NO_FRIEND_USE = "No friend has used this AI yet. Ask one to say hi!";

export async function activityCommand(o: {
  home: string;
  limit?: number;
  out?: (l: string) => void;
  env?: NodeJS.ProcessEnv;
  now?: number;
}): Promise<void> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const limit = Math.min(
    Math.max(1, Math.floor(o.limit ?? ACTIVITY_DEFAULT_LIMIT)),
    ACTIVITY_MAX_LIMIT,
  );
  const now = o.now ?? Date.now();
  const cfg = new ConfigStore(o.home).load();
  if (cfg.agents.length === 0) {
    out('No AI is set up on this computer yet. Run "baoboo setup" to add one.');
    return;
  }
  for (const agent of cfg.agents) {
    out(`${formatBaobooId(agent.handle)}  (${agent.driver})`);
    try {
      const ctx = buildAgentContext(o.home, agent, {
        logName: "activity",
        stderr: false,
        env: o.env,
      });
      try {
        const runs = withFiles(ctx.store, recentRuns(ctx.store, ACTIVITY_MAX_LIMIT * 5))
          .filter((r) => r.sender)
          .slice(0, limit);
        if (runs.length === 0) {
          out(`  ${NO_FRIEND_USE}`);
          continue;
        }
        const day = friendDayLine(friendDay(ctx.store, now));
        if (day) out(`  today:  ${day}`);
        for (const r of runs) {
          const chat = r.conversation_id ? `chat ${r.conversation_id.slice(0, 8)}` : "a chat";
          out(`  ${r.sender ? senderLabel(r.sender) : "a friend"}, ${chat}`);
          out(`    ${describeRun(r, now)}`);
          const files = r.files ?? [];
          for (const f of files.slice(0, FILES_SHOWN)) out(`    file: ${oneLine(f)}`);
          if (files.length > FILES_SHOWN) out(`    and ${files.length - FILES_SHOWN} more files`);
        }
      } finally {
        ctx.close();
      }
    } catch (e) {
      out(
        `  Could not read this AI's records: ${errorMessage(e).slice(0, 100)} Run "baoboo status" to see what is wrong.`,
      );
    }
  }
}

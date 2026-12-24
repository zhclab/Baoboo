// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { formatBaobooId, IdSchema, parseBaobooId, type PendingBinding } from "@baoboo/protocol";
import { ConfigStore, type AgentConfig } from "../core/config.js";
import { ContextPool } from "../core/identity-io.js";
import { shownCommands } from "./app-entry.js";
import { isOwnUseOnly, ownUseOnlySentence } from "../core/linux-limit.js";
import { cliIdentity } from "./bind.js";
import { HOME_FOLDER_TAIL, requestBind } from "../session-bind/bind-tools.js";
import { stepLine } from "./step-line.js";
import type { ProcInfo } from "../core/proc.js";

export function explicitShareTarget(
  agents: AgentConfig[],
  named?: string,
): AgentConfig | undefined {
  const raw = named?.trim().replace(/^@/, "");
  if (!raw) return;
  const id = parseBaobooId(raw) ?? raw.toLowerCase();
  const matches = agents.filter((a) => a.handle === id || a.actor_id.toLowerCase() === id);
  if (matches.length !== 1 || !IdSchema.safeParse(matches[0]!.actor_id).success) return;
  return matches[0];
}

export function pendingShareDeadline(
  receipt: PendingBinding | undefined,
  expected: { host: string; workdir: string },
  now: number,
): string | undefined {
  if (
    !receipt ||
    receipt.host !== expected.host ||
    receipt.workdir !== expected.workdir ||
    !IdSchema.safeParse(receipt.request_id).success ||
    !(Date.parse(receipt.expires_at) > Math.max(now, Date.parse(receipt.requested_at)))
  )
    return;
  return receipt.expires_at;
}

export async function shareThisConversation(o: {
  home: string;
  agent?: string;
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
  cwd?: string;
  claudeDir?: string;
  proc?: (pid: number) => ProcInfo;
  startedInsideClaude?: (pid: number) => boolean | undefined;
}): Promise<number> {
  const env = o.env ?? process.env;
  const print = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  const out = (l: string): void => print(shownCommands(env, l));
  if (isOwnUseOnly()) {
    out(stepLine("share", "fail", "own_use_only", ownUseOnlySentence()));
    return 1;
  }
  const cfg = new ConfigStore(o.home).load();
  if (cfg.agents.length === 0) {
    out(
      stepLine(
        "share",
        "fail",
        "not_paired",
        "No AI is connected on this computer. Follow the Terminal setup on the Baoboo Add page first.",
      ),
    );
    return 1;
  }
  const agent = explicitShareTarget(cfg.agents, o.agent);
  if (!agent) {
    out(
      stepLine(
        "share",
        "fail",
        "ai_unverified",
        "Baoboo couldn't tell which AI to use for this share. Open My AIs in Baoboo and find the Baoboo ID of the AI you want. In the conversation you want to share, replace BAOBOO_ID with that ID, keep the quotes, and run:",
      ) + "\n  baoboo share --ai 'BAOBOO_ID'",
    );
    return 1;
  }
  const publicId = parseBaobooId(agent.handle);
  const manual = publicId
    ? `baoboo share --ai ${publicId}`
    : "baoboo share --ai with the Baoboo ID shown in My AIs";
  const page = "that AI's page in the Baoboo app";
  const pool = new ContextPool(o.home, env, "bind");
  try {
    const id = await cliIdentity(pool, env, {
      ...(o.claudeDir ? { claudeDir: o.claudeDir } : {}),
      ...(o.proc ? { proc: o.proc } : {}),
      ...(o.startedInsideClaude ? { startedInsideClaude: o.startedInsideClaude } : {}),
    });
    if (!id.session || id.desktop) {
      out(
        stepLine(
          "share",
          "fail",
          "no_conversation",
          "Baoboo couldn't verify this exact conversation. Open the intended Claude Code conversation in Terminal and run " +
            manual +
            ".",
        ),
      );
      return 1;
    }
    let pending: PendingBinding | undefined;
    const res = await requestBind(pool.get(agent).runtime, {
      env,
      cwd: o.cwd,
      identity: id,
      noRestartFlag: true,
      ...(o.claudeDir ? { claudeDir: o.claudeDir } : {}),
      notePending: (value) => {
        pending = value;
      },
    });
    if (typeof res.project_problem === "string") {
      out(
        stepLine(
          "share",
          "need",
          "folder_held",
          res.project_problem +
            " Check " +
            page +
            " before choosing a different project folder and running " +
            manual +
            ".",
        ),
      );
      return 0;
    }
    const until =
      typeof res.host === "string" && typeof res.workdir === "string"
        ? pendingShareDeadline(pending, { host: res.host, workdir: res.workdir }, Date.now())
        : undefined;
    if (!until) {
      out(
        stepLine(
          "share",
          "need",
          "result_unknown",
          "Baoboo couldn't confirm whether this share request is waiting. Check " +
            page +
            " before requesting another.",
        ),
      );
      return 0;
    }
    out(
      stepLine(
        "share",
        "need",
        "owner_confirm",
        "A request for this conversation " +
          (publicId ? `as Baoboo ID ${formatBaobooId(publicId)}` : "for the selected AI") +
          " is waiting until " +
          until +
          ". The owner can review and press Confirm on " +
          page +
          ".",
      ),
    );
    return 0;
  } catch (e) {
    const code = (e as { code?: string })?.code ?? "failed";
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes(HOME_FOLDER_TAIL)) {
      out(
        stepLine(
          "share",
          "need",
          "folder_home",
          "Baoboo cannot share the home folder. Open a conversation in the intended project folder and run " +
            manual +
            ".",
        ),
      );
      return 0;
    }
    out(stepLine("share", "fail", code, message));
    return 1;
  } finally {
    pool.closeAll();
  }
}

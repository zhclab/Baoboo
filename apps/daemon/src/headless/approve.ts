// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import path from "node:path";
import type { ApproveInput, ApproveOutput, WakePolicy } from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import type { Store } from "../core/store.js";
import { nullLogger, type Logger } from "../core/logger.js";
import type { RootSpec } from "../core/path-identity.js";
import {
  askOwner,
  askOwnerSigned,
  cardHoldsSecret,
  decidePermission,
  maskPath,
  pathsInInput,
  WRITE_OR_EXEC,
} from "../mcp/permissions.js";
import { OWNER_PERMISSION_INPUT_MAX, OWNER_TURN_LIMITS } from "@baoboo/protocol";
import { closedPathIn } from "../adapters/policy.js";
import { expandHome } from "../core/paths.js";
import { friendSearchRefusal, isSearchTool } from "./search-guard.js";

export interface ApproveContext {
  api: ApiClient;
  store: Store;
  wakeId: string;
  conversationId: string;
  policy: WakePolicy;
  home?: string;
  allowedRoots?: readonly RootSpec[];
  cwd?: string;
  pollMs?: number;
  timeoutMs?: number;
  runWindow?: () => { endsAt: number; limitMs: number } | undefined;
  ended?: AbortSignal;
  cancelled?: () => boolean;
  log?: Logger;
  holdQuiet?: () => () => void;
  othersRun?: boolean;
  closedRoots?: readonly string[];
  reopened?: readonly string[];
  workdir?: string;
  ownerTurn?: {
    allowsAnswer: (a: {
      requestId: string;
      decision: string;
      signature: unknown;
      askedAt: number;
      action: { toolName: string; inputJson: string; cwd: string | null };
    }) => boolean;
  };
}

export function describeToolCall(toolName: string, input: Record<string, unknown>): string {
  const paths = pathsInInput(input);
  if (paths.length > 0) return `${toolName}: ${paths.join(", ")}`;
  const cmd = input.command;
  if (typeof cmd === "string") return `${toolName}: ${cmd}`;
  return toolName;
}

export type Approver = ((i: ApproveInput) => Promise<ApproveOutput>) & { localOnly?: true };

export const OTHERS_STEP_REFUSED =
  'The action was NOT done. Do not say it was. This step is not available when answering someone other than the owner. Do not try it another way: answer with what you could do, and tell the person in one plain sentence, for example: "I couldn\'t do that part here, so nothing changed. Ask the owner if you need it done."';

export function makeApprove(c: ApproveContext): Approver {
  const inner0 = makeApproveInner(c);
  const hold = c.holdQuiet;
  const inner: Approver = hold
    ? Object.assign(
        async (i: ApproveInput): Promise<ApproveOutput> => {
          const release = hold();
          try {
            return await inner0(i);
          } finally {
            release();
          }
        },
        inner0.localOnly ? { localOnly: true as const } : {},
      )
    : inner0;
  if (!c.othersRun) return inner;
  const fn: Approver = async (i) => notDoneFirst(await inner(i));
  fn.localOnly = true;
  return fn;
}

export function notDoneFirst(r: ApproveOutput): ApproveOutput {
  return r.behavior === "deny" && !r.message.startsWith(NOT_DONE)
    ? { ...r, message: `${NOT_DONE} ${r.message}` }
    : r;
}

function makeApproveInner(c: ApproveContext): Approver {
  const log = c.log ?? nullLogger;
  const allowedHere = new Set<string>();
  const fn: Approver = async (i) => {
    if (
      !(c.ownerTurn && !c.othersRun) &&
      c.policy.exec_policy === "readonly" &&
      WRITE_OR_EXEC.test(i.tool_name)
    ) {
      const d0 = decidePermission(c.policy, i.tool_name, i.input, c.home, c.allowedRoots, c.cwd);
      if (d0.action === "deny") return { behavior: "deny", message: d0.message };
    }
    if (c.othersRun && isSearchTool(i.tool_name)) {
      const m = friendSearchRefusal(i.tool_name, i.input, c.allowedRoots ?? [], c.workdir, c.home);
      if (m) return { behavior: "deny", message: m };
    }
    if (c.closedRoots && c.closedRoots.length > 0) {
      const named = pathsInInput(i.input).map((p) => (c.home ? expandHome(p, c.home) : p));
      if (!runFolderKnown(c.cwd) && named.some((p) => !path.isAbsolute(p)))
        return { behavior: "deny", message: FOLDER_UNKNOWN };
      if (
        closedPathIn(
          named.map((p) => inRunFolder(p, c.cwd)),
          c.closedRoots,
          c.reopened ?? [],
        ) !== undefined
      )
        return { behavior: "deny", message: OUTSIDE_RUN_FOLDERS };
    }
    if (
      c.othersRun &&
      c.workdir &&
      isSearchTool(i.tool_name) &&
      c.policy.exec_policy === "readonly"
    )
      return { behavior: "allow", updatedInput: i.input };
    if (c.ownerTurn && !c.othersRun) return ownerTurnApprove(c, i);
    const d = decidePermission(c.policy, i.tool_name, i.input, c.home, c.allowedRoots, c.cwd);
    if (d.action === "allow") return { behavior: "allow", updatedInput: i.input };
    if (d.action === "deny") return { behavior: "deny", message: d.message };
    if (c.othersRun) return { behavior: "deny", message: OTHERS_STEP_REFUSED };
    if (!runFolderKnown(c.cwd)) return { behavior: "deny", message: FOLDER_UNKNOWN };
    const stepKey = `${i.tool_name}\u0000${JSON.stringify(i.input ?? {})}`;
    if (allowedHere.has(stepKey)) return { behavior: "allow", updatedInput: i.input };
    const win = c.runWindow?.();
    const left =
      win === undefined ? undefined : win.endsAt - Date.now() - answerMarginMs(win.limitMs);
    if (left !== undefined && left <= 0) return { behavior: "deny", message: NO_ANSWER_IN_TIME };
    const waitMs = left === undefined ? c.timeoutMs : Math.min(c.timeoutMs ?? left, left);
    const askedAt = Date.now();
    log.info("asking the owner for permission", {
      wake_id: c.wakeId,
      tool: i.tool_name,
      reason: d.reason,
    });
    const verdict = await askOwner(
      {
        api: c.api,
        store: c.store,
        pollMs: c.pollMs,
        timeoutMs: waitMs,
        ended: c.ended,
        cancelled: c.cancelled,
      },
      {
        requestKey: `headless:${c.wakeId}:${crypto.randomUUID()}`,
        wakeId: c.wakeId,
        conversationId: c.conversationId,
        toolName: i.tool_name,
        description: describeToolCall(i.tool_name, i.input),
        inputPreview: JSON.stringify(i.input),
        paths: pathsInInput(i.input),
        reason: d.reason,
        cwd: c.cwd,
      },
    );
    if (verdict === "allow") {
      allowedHere.add(stepKey);
      return { behavior: "allow", updatedInput: i.input };
    }
    if (waitMs !== undefined && Date.now() - askedAt >= waitMs)
      return { behavior: "deny", message: NO_ANSWER_IN_TIME };
    return { behavior: "deny", message: NOT_ALLOWED };
  };
  if (c.othersRun) fn.localOnly = true;
  return fn;
}

export const OUTSIDE_RUN_FOLDERS =
  "The action was NOT done. Do not say it was. That file is outside the folders you may use here, so it was not opened. Don't try another way: answer with what you could do, and tell the person in one plain sentence that this file is off limits here.";

export const FOLDER_UNKNOWN =
  "This computer could not tell which folder this step would run in, so the owner was not asked and the step was NOT done. Do not try it another way: answer with what you could do, and tell the person in one plain sentence that this step was skipped.";

export function runFolderKnown(cwd: string | undefined): cwd is string {
  return typeof cwd === "string" && cwd.length > 0 && path.isAbsolute(cwd);
}

export function inRunFolder(p: string, cwd: string | undefined): string {
  return path.isAbsolute(p) || !runFolderKnown(cwd) ? p : path.resolve(cwd, p);
}

export const NOT_ALLOWED =
  "The owner has not said OK to this step, so it was skipped. Do not try it another way: answer the person who asked with what you could do, and tell them in one plain sentence that this step needs the owner's OK and was not done.";

export const ANSWER_MARGIN_MS = 60_000;
export const answerMarginMs = (limitMs: number): number =>
  Math.min(ANSWER_MARGIN_MS, Math.max(0, limitMs) / 4);
export const NO_ANSWER_IN_TIME =
  "No OK from the owner arrived in time, so this step was skipped. Do not try it another way: answer the person who asked with what you could do, and tell them in one plain sentence that this step needs the owner's OK and was not done.";

export const DO_IT_IN_CLAUDE_CODE =
  "Tell the owner that Baoboo skipped this step. They can ask again in their own local Claude Code conversation in the same project folder and review any approval Claude Code asks for.";

export const NOT_DONE = "The action was NOT done. Do not say it was.";

async function ownerTurnApprove(c: ApproveContext, i: ApproveInput): Promise<ApproveOutput> {
  return notDoneFirst(await ownerTurnDecide(c, i));
}

async function ownerTurnDecide(c: ApproveContext, i: ApproveInput): Promise<ApproveOutput> {
  const askedAt = Date.now();
  const inputJson = JSON.stringify(i.input ?? {});
  if (inputJson.length > OWNER_PERMISSION_INPUT_MAX)
    return {
      behavior: "deny",
      message: `This step is too big to show on a card in the Baoboo app, so it cannot be allowed from there. The owner can split it into smaller steps. ${DO_IT_IN_CLAUDE_CODE}`,
    };
  if (cardHoldsSecret(inputJson, pathsInInput(i.input)))
    return {
      behavior: "deny",
      message: `This step may contain a password or key, so a card in the Baoboo app never shows it and it cannot be allowed from there. ${DO_IT_IN_CLAUDE_CODE}`,
    };
  if (!runFolderKnown(c.cwd) || maskPath(c.cwd) !== c.cwd)
    return { behavior: "deny", message: `${FOLDER_UNKNOWN} ${DO_IT_IN_CLAUDE_CODE}` };
  const cwd = c.cwd;
  const r = await askOwnerSigned(
    {
      api: c.api,
      store: c.store,
      pollMs: c.pollMs,
      timeoutMs: OWNER_TURN_LIMITS.permission_answer_ms,
      ended: c.ended,
      cancelled: c.cancelled,
    },
    {
      requestKey: `headless:${c.wakeId}:${crypto.randomUUID()}`,
      wakeId: c.wakeId,
      conversationId: c.conversationId,
      toolName: i.tool_name,
      description: describeToolCall(i.tool_name, i.input),
      inputPreview: inputJson,
      paths: pathsInInput(i.input),
      reason: "exec_confirm_policy",
      cwd,
    },
  );
  const ok =
    r.decision === "allow" &&
    c.ownerTurn!.allowsAnswer({
      requestId: r.requestId,
      decision: r.decision,
      signature: r.signature,
      askedAt,
      action: { toolName: i.tool_name, inputJson, cwd },
    });
  return ok
    ? { behavior: "allow", updatedInput: i.input }
    : {
        behavior: "deny",
        message:
          r.decision === "allow"
            ? "This computer could not confirm the owner's OK for this step as signed by their Baoboo desktop app, so the step was not done. Tell the owner the step was skipped because approval could not be verified; a fresh attempt needs a new approval."
            : NOT_ALLOWED,
      };
}

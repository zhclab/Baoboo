// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { decide, nextStart } from "@baoboo/protocol/ask";
import type { AiQueue, AskDecision, AskFacts, Waiting } from "@baoboo/protocol/ask";
import { ASK_RULE_SERVER_CAPABILITY as SERVER_SAYS_ON } from "@baoboo/protocol/ask/wire";
import { testOnlyEnv } from "../core/buildflags.js";

export type * from "@baoboo/protocol/ask";

export {
  ASK_CANCEL_EVENT,
  ASK_RULE_CODEX_DEVICE_CAPABILITY,
  ASK_ID_GATE_DEVICE_CAPABILITY,
  ASK_ID_REPORT_CAPABILITY,
  ASK_REPORT_EVERY_MS,
  ASK_REPORT_FRESH_MS,
  ASK_RULE_DEVICE_CAPABILITY,
  ASK_STOPS_CAPABILITY,
  ASK_RULE_SERVER_CAPABILITY,
  ASK_RULE_VERSION,
  ASK_TICKET_HEADER,
  AskTicketSchema,
  PERSON_CUT_EVENT,
  PersonCutPayloadSchema,
  ticketFromHeader,
} from "@baoboo/protocol/ask/wire";
export type { AskTicket, PersonCutPayload } from "@baoboo/protocol/ask/wire";

export type ComputerAskFacts = Omit<AskFacts, "kind" | "where">;

export type RuleAnswer<D> =
  { readonly rule: "off" } | { readonly rule: "on"; readonly decision: D };

const OFF: { readonly rule: "off" } = Object.freeze({ rule: "off" });

export type ServerHas = (capability: string) => boolean;

export function askRuleOn(env: NodeJS.ProcessEnv = process.env, serverHas?: ServerHas): boolean {
  return testOnlyEnv(env, "BAOBOO_ASK_RULE") === "1" || serverHas?.(SERVER_SAYS_ON) === true;
}

export function ruleOnAsk(
  env: NodeJS.ProcessEnv,
  facts: ComputerAskFacts,
  serverHas?: ServerHas,
): RuleAnswer<AskDecision> {
  if (!askRuleOn(env, serverHas)) return OFF;
  return { rule: "on", decision: decide({ ...facts, kind: "ask", where: "computer" }) };
}

export function ruleOnStart(
  env: NodeJS.ProcessEnv,
  queue: AiQueue,
  slots: number,
  serverHas?: ServerHas,
): RuleAnswer<Waiting | null> {
  if (!askRuleOn(env, serverHas)) return OFF;
  return { rule: "on", decision: nextStart(queue, slots) };
}

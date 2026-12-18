// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema } from "../common.js";
import { AskTicketSchema, type AskTicket } from "../session/claim.js";

export { AskTicketSchema, type AskTicket };

export const ASK_RULE_DEVICE_CAPABILITY = "askrule.v1";

export const ASK_RULE_CODEX_DEVICE_CAPABILITY = "askrule.codex.v1";

export const ASK_ID_GATE_DEVICE_CAPABILITY = "idgate.v1";

export const ASK_ID_REPORT_CAPABILITY = "idgate.server.v1";

export const ASK_STOPS_CAPABILITY = "ask_stops.v1";

export const ASK_REPORT_FRESH_MS = 5 * 60_000;
export const ASK_REPORT_EVERY_MS = 2 * 60_000;

export const ASK_RULE_SERVER_CAPABILITY = "askrule.server.v1";

export const ASK_RULE_VERSION = 1;

export const ASK_TICKET_HEADER = "baoboo-ask-ticket";

export const ASK_CANCEL_EVENT = "wake.cancelled";

export const PERSON_CUT_EVENT = "person.cut";

export const PersonCutPayloadSchema = z.strictObject({
  actor_id: IdSchema,
  cut_gen: z.number().int().min(1),
});
export type PersonCutPayload = z.infer<typeof PersonCutPayloadSchema>;

export function ticketFromHeader(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = AskTicketSchema.safeParse({ nonce: value.trim() });
  return t.success ? t.data.nonce : null;
}

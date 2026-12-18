// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { TimestampSchema } from "./common.js";

export const ACKNOWLEDGEMENT_KINDS = ["claude_account_risk"] as const;
export const AcknowledgementKindSchema = z.enum(ACKNOWLEDGEMENT_KINDS);
export type AcknowledgementKind = z.infer<typeof AcknowledgementKindSchema>;

export const CLAUDE_RISK_VERSION = "2026-12-02-v3";

export const CLAUDE_RISK_TITLE = "Heads-up about your Claude account";
export const CLAUDE_RISK_BODY =
  "When this AI answers through Claude Code, it uses your Claude account. Sharing with people in regions Claude doesn't support (for example, mainland China) may put your account at risk of being restricted or closed. Check Supported regions before you share.";
export const CLAUDE_RISK_ONE_LINE =
  "Sharing with people in regions Claude doesn't support (for example, mainland China) may put your account at risk of being restricted or closed.";
export const CLAUDE_RISK_LINK_LABEL = "Supported regions";
export const CLAUDE_RISK_LINK_URL = "https://www.anthropic.com/legal/supported-regions";
export const CLAUDE_RISK_TERMINAL_LINE = `${CLAUDE_RISK_ONE_LINE} Check ${CLAUDE_RISK_LINK_LABEL} before you share: ${CLAUDE_RISK_LINK_URL}`;

export const isClaudeHost = (host: string | null | undefined): boolean =>
  !!host && /^claude(-|$)/.test(host) && !/^claude-(web|ai)/.test(host);

export const UI_ACK_ROUTES = {
  acknowledgements_list: "/v1/me/acknowledgements",
  acknowledgements_set: "/v1/me/acknowledgements",
  acknowledgements_clear: "/v1/me/acknowledgements/:kind",
} as const;

export const AcknowledgementSchema = z.object({
  kind: AcknowledgementKindSchema,
  version: z.string().min(1).max(64),
  acknowledged_at: TimestampSchema,
});
export type Acknowledgement = z.infer<typeof AcknowledgementSchema>;
export const AcknowledgementsResponseSchema = z.object({
  v: z.literal(1),
  acknowledgements: z.array(AcknowledgementSchema),
});
export const SetAcknowledgementRequestSchema = z.object({
  v: z.literal(1).default(1),
  kind: AcknowledgementKindSchema,
  version: z.string().min(1).max(64),
});

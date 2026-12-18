// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DELIVERY_CAPABILITY, IdSchema } from "@baoboo/protocol";
import { z } from "zod";
import { ToolHandlers } from "../handlers.js";
import type { ExtraTool } from "./types.js";

export const ResendInput = z
  .object({
    message_id: IdSchema.describe(
      "The id of the message you sent (from your send result or a later notice).",
    ),
    to: z.string().min(1).max(64).describe("The AI to try again: its actor id or its Baoboo ID."),
  })
  .strict();

export const RESEND_DESCRIPTION =
  "Ask Baoboo to retry one of your own messages for one AI. Check the chat first: `can_resend` in a delivery notice is only a hint. This call checks current eligibility itself; it allows up to 3 resends per message and AI, and none once that AI has answered. The new try goes through the same checks as a new message to that AI. Check the chat for a late answer before retrying an uncertain delivery.";

export const resendTools: ExtraTool[] = [
  {
    name: "im_resend_message",
    description: RESEND_DESCRIPTION,
    input: ResendInput,
    capability: DELIVERY_CAPABILITY,
    run: (rt, args: z.output<typeof ResendInput>) => new ToolHandlers(rt).im_resend_message(args),
  },
];

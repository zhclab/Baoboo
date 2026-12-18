// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ClaimWakeResponseSchema, WakeSchema } from "@baoboo/protocol";
import type { ClaimPersonaSchema, WakeScheduleSchema } from "@baoboo/protocol";
import { z } from "zod";

export const P1_WAKE_CAPABILITIES: readonly string[] = [];
export type WakeP1 = z.infer<typeof WakeSchema> & { schedule?: z.infer<typeof WakeScheduleSchema> };
export const WakeP1Schema = WakeSchema as unknown as z.ZodType<WakeP1>;
export const WakeIntakeSchema = WakeSchema as unknown as z.ZodType<WakeP1>;
export type ClaimP1 = Omit<z.infer<typeof ClaimWakeResponseSchema>, "wake"> & {
  wake: WakeP1;
  persona?: z.infer<typeof ClaimPersonaSchema>;
  binding?: unknown;
};
export const ClaimP1Schema = ClaimWakeResponseSchema.extend({
  binding: z.unknown().optional(),
}) as unknown as z.ZodType<ClaimP1>;

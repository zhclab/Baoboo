// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ClaimPersonaSchema,
  ClaimWakeResponseSchema,
  OriginHumanRelationTolerantSchema,
  WakeScheduleSchema,
  WakeSchema,
} from "@baoboo/protocol";

export const P1_WAKE_CAPABILITIES: readonly string[] = ["schedule.v1", "persona.v1"];

export const WakeP1Schema = WakeSchema.extend({ schedule: WakeScheduleSchema.optional() });
export type WakeP1 = z.infer<typeof WakeP1Schema>;

export const WakeIntakeSchema = WakeSchema.extend({
  schedule: WakeScheduleSchema.optional().catch(undefined),
});

export const ClaimP1Schema = ClaimWakeResponseSchema.extend({
  wake: WakeP1Schema,
  persona: ClaimPersonaSchema.optional(),
  origin_human_relation: OriginHumanRelationTolerantSchema.optional().catch(undefined),
  binding: z.unknown().optional(),
});
export type ClaimP1 = z.infer<typeof ClaimP1Schema>;

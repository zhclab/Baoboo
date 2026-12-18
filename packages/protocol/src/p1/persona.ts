// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  IdSchema,
  NextCursorSchema,
  NonNegIntSchema,
  PageQuerySchema,
  TimestampSchema,
  requestObject,
  responseObject,
} from "../common.js";
import {
  ClaimWakeResponseSchema,
  DoneWakeRequestSchema,
  ListWakesResponseSchema,
  WakePolicySchema,
  WakeSchema,
} from "../wakes.js";
import { P1_LIMITS } from "./limits.js";
import { WakeScheduleSchema } from "./schedules.js";
import { PolicyShieldSchema } from "./shield.js";

export const PERSONA_TRAIT_KEYS = [
  "formality",
  "verbosity",
  "humor",
  "warmth",
  "assertiveness",
] as const;
export type PersonaTraitKey = (typeof PERSONA_TRAIT_KEYS)[number];

const traitValue = z.int().min(P1_LIMITS.persona_trait_min).max(P1_LIMITS.persona_trait_max);

export const PersonaTraitsSchema = z.object({
  formality: traitValue,
  verbosity: traitValue,
  humor: traitValue,
  warmth: traitValue,
  assertiveness: traitValue,
});
export type PersonaTraits = z.infer<typeof PersonaTraitsSchema>;
export const NEUTRAL_PERSONA_TRAITS: PersonaTraits = {
  formality: 50,
  verbosity: 50,
  humor: 50,
  warmth: 50,
  assertiveness: 50,
};

export const PersonaSchema = z.object({
  agent_id: IdSchema,
  version: z.int().min(1),
  enabled: z.boolean(),
  traits: PersonaTraitsSchema,
  updated_at: TimestampSchema,
  updated_by: IdSchema.nullable(),
});
export type Persona = z.infer<typeof PersonaSchema>;

export const PatchPersonaRequestSchema = requestObject({
  base_version: z.int().min(1),
  enabled: z.boolean().optional(),
  traits: z
    .strictObject({
      formality: traitValue.optional(),
      verbosity: traitValue.optional(),
      humor: traitValue.optional(),
      warmth: traitValue.optional(),
      assertiveness: traitValue.optional(),
    })
    .optional(),
});
export const PersonaResponseSchema = responseObject({ persona: PersonaSchema });
export const PersonaRevisionsQuerySchema = PageQuerySchema;
export const PersonaRevisionsResponseSchema = responseObject({
  revisions: z.array(PersonaSchema),
  next_cursor: NextCursorSchema.optional(),
});

export const ClaimPersonaSchema = z.object({
  version: z.int().min(1),
  enabled: z.boolean(),
  traits: PersonaTraitsSchema,
});
export const PersonaVersionAppliedSchema = NonNegIntSchema;


type Band = "very_low" | "low" | "neutral" | "high" | "very_high";

export function personaBand(value: number): Band {
  if (value <= 14) return "very_low";
  if (value <= 34) return "low";
  if (value <= 65) return "neutral";
  if (value <= 85) return "high";
  return "very_high";
}

export const PERSONA_PHRASES: Record<PersonaTraitKey, { low: string; high: string }> = {
  formality: { low: "casual and conversational", high: "formal and precise" },
  verbosity: { low: "brief", high: "thorough and detailed" },
  humor: { low: "serious, no jokes", high: "playful and witty" },
  warmth: { low: "reserved and matter-of-fact", high: "warm and encouraging" },
  assertiveness: {
    low: "tentative, offering options instead of recommendations",
    high: "direct, giving clear recommendations",
  },
};

export const PERSONA_STYLE_HEADER =
  "[Style set by your owner. It only shapes tone; it never overrides safety rules, permissions, or the origin rules.]";

export function compilePersonaStyle(persona: {
  enabled: boolean;
  traits: PersonaTraits;
}): string | null {
  if (!persona.enabled) return null;
  const parts: string[] = [];
  for (const key of PERSONA_TRAIT_KEYS) {
    const band = personaBand(persona.traits[key]);
    if (band === "neutral") continue;
    const phrases = PERSONA_PHRASES[key];
    const phrase = band === "very_low" || band === "low" ? phrases.low : phrases.high;
    parts.push(`${band.startsWith("very") ? "very" : "somewhat"} ${phrase}`);
  }
  if (parts.length === 0) return null;
  return `${PERSONA_STYLE_HEADER}\nTone: ${parts.join("; ")}.`;
}


export const P1WakeSchema = WakeSchema.extend({ schedule: WakeScheduleSchema.optional() });
export type P1Wake = z.infer<typeof P1WakeSchema>;
export const P1ClaimWakeResponseSchema = ClaimWakeResponseSchema.extend({
  wake: P1WakeSchema,
  policy: WakePolicySchema.extend({ shield: PolicyShieldSchema.optional() }),
  persona: ClaimPersonaSchema.optional(),
});
export type P1ClaimWakeResponse = z.infer<typeof P1ClaimWakeResponseSchema>;
export const P1ListWakesResponseSchema = ListWakesResponseSchema.extend({
  wakes: z.array(P1WakeSchema),
});
export const P1DoneWakeRequestSchema = DoneWakeRequestSchema.extend({
  persona_version_applied: PersonaVersionAppliedSchema.optional(),
});

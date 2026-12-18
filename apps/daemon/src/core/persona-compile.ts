// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  compilePersonaStyle,
  type ClaimPersonaSchema as ClaimPersonaSchemaType,
} from "@baoboo/protocol";
import type { z } from "zod";

type ClaimPersona = z.infer<typeof ClaimPersonaSchemaType>;

export const PERSONA_COMPILER_VERSION = 1;

export interface CompiledPersona {
  fragment: string | null;
  appliedVersion: number | undefined;
}

export function compilePersona(
  persona: ClaimPersona | undefined,
  localMode: "on" | "off" = "on",
): CompiledPersona {
  if (!persona || localMode === "off") return { fragment: null, appliedVersion: undefined };
  return {
    fragment: compilePersonaStyle({ enabled: persona.enabled, traits: persona.traits }),
    appliedVersion: persona.version,
  };
}

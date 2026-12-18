// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { AdapterSpecSchema, type AdapterSpec, type AdapterSpecInput } from "../spec.js";
import { validateSpecTemplates } from "../template.js";
import { agy, agyAcp } from "./agy.js";
import { bindFor } from "./bind.js";
import { gemini, geminiAcp } from "./gemini.js";
import { opencode, opencodeAcp } from "./opencode.js";
import * as o from "./others.js";

export const PRESET_INPUTS: AdapterSpecInput[] = [
  agy,
  agyAcp,
  opencode,
  opencodeAcp,
  gemini,
  geminiAcp,
  o.hermes,
  o.openclaw,
  o.zcode,
  o.qwen,
  o.qwenAcp,
  o.cursor,
  o.cursorAcp,
  o.grok,
  o.kimi,
  o.kimiAcp,
  o.copilot,
  o.copilotAcp,
  o.gooseAcp,
  o.clineAcp,
  o.claudeGlm,
  o.claudeKimi,
  o.claudeDeepseek,
];

export function withBind(input: AdapterSpecInput): AdapterSpecInput {
  return {
    ...input,
    session_bind: { ...bindFor(input.name), ...(input.session_bind ?? {}) },
  } as AdapterSpecInput;
}

export function parseSpec(input: unknown): AdapterSpec {
  const spec = AdapterSpecSchema.parse(input);
  const problems = validateSpecTemplates(spec);
  if (problems.length > 0) throw new Error(`adapter "${spec.name}": ${problems.join("; ")}`);
  return spec;
}

export const PRESETS: AdapterSpec[] = PRESET_INPUTS.map((p) => parseSpec(withBind(p)));

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { WakeSchedule } from "@baoboo/protocol";
import { escapeBlockText } from "../mcp/origin.js";

const MAX_INSTRUCTION_CHARS = 8000;

export function renderScheduledInstruction(
  s: Pick<WakeSchedule, "instruction" | "scheduled_for" | "trigger">,
): string {
  const text = [...s.instruction].slice(0, MAX_INSTRUCTION_CHARS).join("");
  return [
    "## Scheduled task",
    `This task comes from one of your schedules on Baoboo, set up by your owner or by you. It was set to run at ${s.scheduled_for}${s.trigger === "manual" ? " and your owner started it by hand to try it out" : ""}. Handle it within this run's permissions and the rules above, and keep passwords and keys private.`,
    "<baoboo_scheduled_instruction>",
    escapeBlockText(text).replace(
      /<\/baoboo_scheduled_instruction\s*>/gi,
      "&lt;/baoboo_scheduled_instruction&gt;",
    ),
    "</baoboo_scheduled_instruction>",
  ].join("\n");
}

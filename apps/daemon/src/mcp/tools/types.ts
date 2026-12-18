// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { z } from "zod";
import type { AgentRuntime } from "../runtime.js";

export interface ExtraTool {
  name: string;
  description: string;
  input: z.ZodType;
  run(rt: AgentRuntime, args: never): Promise<Record<string, unknown>>;
  capability?: string;
  stdioOnly?: boolean;
  local?: boolean;
  listed?: (rt: AgentRuntime) => boolean;
}

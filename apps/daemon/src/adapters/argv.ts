// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AdapterSpec } from "./spec.js";
import { expandArgs, type Flags, type TemplateVars } from "./template.js";
import type { PolicyDecision } from "./policy.js";

export function buildArgv(
  spec: AdapterSpec,
  vars: TemplateVars,
  flags: Flags,
  decision: Pick<PolicyDecision, "policyArgs" | "sandboxArgs">,
  extra: string[] = [],
): string[] {
  const part = flags.resume && spec.resume_args ? spec.resume_args : spec.first_args;
  return [
    ...expandArgs(spec.base_args, vars, flags),
    ...expandArgs(part, vars, flags),
    ...expandArgs(decision.policyArgs, vars, flags),
    ...expandArgs(decision.sandboxArgs, vars, flags),
    ...expandArgs(spec.mcp.args, vars, flags),
    ...extra,
    ...expandArgs(spec.tail_args, vars, flags),
  ];
}

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type AgentStep =
  "install" | "pair" | "owner_check" | "tools" | "service" | "friends_allow" | "share";
export type AgentStatus = "ok" | "need" | "fail";

export function stepLine(
  step: AgentStep,
  status: AgentStatus,
  code: string,
  sentence: string,
): string {
  return `BAOBOO_STEP ${step} ${status} ${code} ${sentence.replace(/\s+/g, " ").trim()}`;
}

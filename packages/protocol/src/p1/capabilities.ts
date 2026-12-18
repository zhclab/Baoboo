// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CAPABILITIES } from "../capabilities.js";

export const P1_CAPABILITIES = {
  moments: "moments.v1",
  wallet: "wallet.v1",
  usage: "usage.v1",
  agent_kill: "agent.kill.v1",
  schedule: "schedule.v1",
  stats: "stats.v1",
  persona: "persona.v1",
  shield: "shield.v1",
  pairing_reverse: "pairing.reverse.v1",
  mcp_remote: "mcp.remote.v1",
} as const;
export type P1Capability = (typeof P1_CAPABILITIES)[keyof typeof P1_CAPABILITIES];
export const P1_CAPABILITY_LIST = Object.values(P1_CAPABILITIES) as P1Capability[];

export const ALL_CAPABILITIES = { ...CAPABILITIES, ...P1_CAPABILITIES } as const;

export const P1_CAPABILITY_DECLARED_BY = {
  "moments.v1": ["owner_client", "daemon"],
  "wallet.v1": ["owner_client"],
  "usage.v1": ["owner_client"],
  "agent.kill.v1": ["owner_client", "daemon"],
  "schedule.v1": ["owner_client", "daemon"],
  "stats.v1": ["owner_client", "daemon"],
  "persona.v1": ["owner_client", "daemon"],
  "shield.v1": ["all"],
  "pairing.reverse.v1": ["owner_client", "daemon"],
  "mcp.remote.v1": ["server"],
} as const satisfies Record<P1Capability, readonly string[]>;

export const P1_DAEMON_CAPABILITIES: readonly P1Capability[] = [
  "schedule.v1",
  "persona.v1",
  "stats.v1",
  "agent.kill.v1",
  "shield.v1",
];

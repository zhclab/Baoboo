// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

export const CAPABILITY_RE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*\.v\d+$/;
export const CapabilitySchema = z
  .string()
  .regex(CAPABILITY_RE, "expected a capability like wake.v1");

export const CAPABILITIES = {
  wake: "wake.v1",
  permission: "permission.v1",
  message_edit: "message.edit.v1",
  message_reactions: "message.reactions.v1",
  nudge: "nudge.v1",
} as const;
export type P0Capability = (typeof CAPABILITIES)[keyof typeof CAPABILITIES];
export const P0_CAPABILITIES = Object.values(CAPABILITIES) as P0Capability[];

export const CAPABILITY_DECLARED_BY = {
  "wake.v1": ["daemon"],
  "permission.v1": ["owner_client", "daemon"],
  "message.edit.v1": ["all"],
  "message.reactions.v1": ["all"],
  "nudge.v1": ["daemon"],
} as const satisfies Record<P0Capability, readonly string[]>;

export function negotiateCapabilities(
  client: readonly string[],
  server: readonly string[],
): string[] {
  const s = new Set(server);
  return [...new Set(client)].filter((c) => s.has(c));
}

export function requiredCapability(eventType: string, payload?: unknown): P0Capability | null {
  switch (eventType) {
    case "wake.assigned":
    case "wake.cancelled":
      return CAPABILITIES.wake;
    case "permission.request":
    case "permission.resolved":
      return CAPABILITIES.permission;
    case "nudge.request":
      return CAPABILITIES.nudge;
    case "message.updated": {
      const change = (payload as { change?: unknown } | undefined)?.change;
      if (change === "edited") return CAPABILITIES.message_edit;
      if (change === "reactions") return CAPABILITIES.message_reactions;
      return null;
    }
    default:
      return null;
  }
}

export function isEventDeliverable(
  event: { type: string; payload?: unknown },
  negotiated: ReadonlySet<string> | readonly string[],
): boolean {
  const need = requiredCapability(event.type, event.payload);
  if (need === null) return true;
  return Array.isArray(negotiated)
    ? negotiated.includes(need)
    : (negotiated as ReadonlySet<string>).has(need);
}

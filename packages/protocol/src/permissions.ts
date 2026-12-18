// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  IdSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "./common.js";

export const PERMISSION_REASONS = [
  "outside_workdir",
  "sensitive_path",
  "exec_confirm_policy",
  "send_file",
] as const;
export const PermissionReasonSchema = z.enum(PERMISSION_REASONS);
export const PermissionReasonTolerantSchema = tolerantEnum(PERMISSION_REASONS);
export type PermissionReason = z.infer<typeof PermissionReasonSchema>;

export const PERMISSION_STATES = ["pending", "allowed", "denied", "expired"] as const;
export const PermissionStateSchema = z.enum(PERMISSION_STATES);
export const PermissionStateTolerantSchema = tolerantEnum(PERMISSION_STATES);
export type PermissionState = z.infer<typeof PermissionStateSchema>;

export const PERMISSION_DECISIONS = ["allow", "deny"] as const;
export const PermissionDecisionSchema = z.enum(PERMISSION_DECISIONS);
export const PermissionDecisionTolerantSchema = tolerantEnum(PERMISSION_DECISIONS);
export type PermissionDecision = z.infer<typeof PermissionDecisionSchema>;

export const PERMISSION_SCOPES = ["once", "always_for_sender"] as const;
export const PermissionScopeSchema = z.enum(PERMISSION_SCOPES);
export const PermissionScopeTolerantSchema = tolerantEnum(PERMISSION_SCOPES);
export type PermissionScope = z.infer<typeof PermissionScopeSchema>;

export const PermissionRequestSchema = z.object({
  id: IdSchema,
  actor_id: IdSchema,
  wake_id: IdSchema.nullable(),
  conversation_id: IdSchema,
  triggered_by_actor_id: IdSchema.nullable(),
  tool_name: z.string(),
  description: z.string(),
  input_preview: z.string(),
  paths: z.array(z.string()),
  reason: PermissionReasonTolerantSchema,
  state: PermissionStateTolerantSchema,
  decision: PermissionDecisionTolerantSchema.nullable(),
  scope: PermissionScopeTolerantSchema.nullable(),
  resolved_by: IdSchema.nullable(),
  created_at: TimestampSchema,
  expires_at: TimestampSchema,
  resolved_at: TimestampSchema.nullable(),
  owner_signature: z.unknown().optional(),
});
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;

export const CreatePermissionRequestSchema = requestObject({
  wake_id: IdSchema.optional(),
  conversation_id: IdSchema,
  tool_name: z.string().min(1),
  description: z.string(),
  input_preview: z.string(),
  paths: z.array(z.string()).optional(),
  reason: PermissionReasonSchema,
  needs_signature: z.boolean().optional(),
  held: z.boolean().optional(),
  cwd: z.string().min(1).max(4096).optional(),
});
export type CreatePermissionRequest = z.infer<typeof CreatePermissionRequestSchema>;

export const ResolvePermissionRequestSchema = requestObject({
  decision: PermissionDecisionSchema,
  scope: PermissionScopeSchema.optional(),
  owner_signature: z
    .strictObject({
      key_id: z.string().regex(/^[0-9a-f]{32}$/),
      signed_at: TimestampSchema,
      sig: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
    })
    .optional(),
});
export const PermissionResponseSchema = responseObject({ request: PermissionRequestSchema });

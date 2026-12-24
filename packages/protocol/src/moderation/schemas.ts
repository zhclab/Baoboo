// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  IdSchema,
  NextCursorSchema,
  PageQuerySchema,
  TimestampSchema,
  cpString,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import { OwnerDeliveryNoticePayloadSchema } from "../delivery/scope.js";
import { SignInMethodSchema } from "../sign-in-methods.js";
import {
  ACCOUNT_STATUSES,
  ADMIN_ACTIONS,
  LIFT_DELETION_CHOICES,
  MODERATION_LIMITS,
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  REPORT_TARGET_TYPES,
} from "./constants.js";

export const RightsSessionBindingSchema = z.strictObject({
  actor_id: IdSchema,
  session_ref: z.string().regex(/^[a-f0-9]{64}$/),
});
export type RightsSessionBinding = z.infer<typeof RightsSessionBindingSchema>;

export const NamedSignOutRequestSchema = z.strictObject({ session: RightsSessionBindingSchema });

export const ReportTargetSchema = z.object({
  type: z.enum(REPORT_TARGET_TYPES),
  id: IdSchema,
});

export const CreateReportRequestSchema = requestObject({
  target: ReportTargetSchema,
  category: z.enum(REPORT_CATEGORIES),
  note: cpString({ max: MODERATION_LIMITS.report_note_max_chars }).optional(),
  block: z.boolean().optional(),
});

export const ReportReceiptSchema = z.object({
  id: IdSchema,
  status: z.enum(REPORT_STATUSES),
  target_type: z.enum(REPORT_TARGET_TYPES),
  category: z.enum(REPORT_CATEGORIES),
  created_at: TimestampSchema,
  blocked: z.boolean(),
  message: z.string(),
});
export const CreateReportResponseSchema = responseObject({ report: ReportReceiptSchema });

export const NOTICE_KINDS = [
  "warning",
  "report_received",
  "report_outcome",
  "deletion_cancelled",
  "usage_cap",
  "relay_stopped",
  "ai_messages_waiting",
  "ai_messages_expired",
  "duplicate_computer",
  "account_reopened",
  "answer_not_sent",
  "plan_used_up",
  "host_needs_attention",
  "sign_in_added",
  "sign_in_removed",
] as const;
export const NoticeSchema = z.object({
  id: IdSchema,
  kind: tolerantEnum(NOTICE_KINDS),
  body: z.string(),
  report_id: IdSchema.nullable(),
  created_at: TimestampSchema,
  read_at: TimestampSchema.nullable(),
  delivery: OwnerDeliveryNoticePayloadSchema.optional().catch(undefined),
});
export const NoticeListResponseSchema = responseObject({
  notices: z.array(NoticeSchema),
  unread: z.int().min(0),
});

export const ConsentStateSchema = z.object({
  required_version: z.string(),
  accepted_version: z.string().nullable(),
  accepted_at: TimestampSchema.nullable(),
  needs_acceptance: z.boolean(),
  update_pending_until: TimestampSchema.optional(),
  deletion_cancelled_at: TimestampSchema.nullable().optional(),
});
export const ConsentResponseSchema = responseObject({ consent: ConsentStateSchema });
export const AcceptConsentRequestSchema = requestObject({
  doc_version: z.string().min(1),
  age_confirmed: z.literal(true),
  terms_accepted: z.literal(true),
});

const DeletionConfirmationSchema = z.string().min(1).max(56);
export const DeleteAccountConfirmationResponseSchema = responseObject({
  owner_actor_id: IdSchema,
  owner_handle: z.string().min(1),
  confirmation: DeletionConfirmationSchema,
});

export const DeleteAccountRequestSchema = requestObject({
  confirm: z.literal("DELETE"),
  confirmation: DeletionConfirmationSchema,
});
export const DeleteAccountResponseSchema = responseObject({
  state: z.literal("pending_deletion"),
  deletion_requested_at: TimestampSchema,
  deletion_due_at: TimestampSchema,
});

export const ExportSchema = z.object({
  id: IdSchema,
  status: z.enum(["pending", "ready", "failed", "expired"]),
  created_at: TimestampSchema,
  ready_at: TimestampSchema.nullable(),
  expires_at: TimestampSchema.nullable(),
  size_bytes: z.int().min(0).nullable(),
  server_time: TimestampSchema.optional(),
});
export const ExportResponseSchema = responseObject({ export: ExportSchema });
export const ExportListResponseSchema = responseObject({ exports: z.array(ExportSchema) });

export const AdminMeResponseSchema = responseObject({
  admin: z.literal(true),
  email: z.string(),
});

const AdminReportBaseSchema = z.object({
  id: IdSchema,
  status: z.enum(REPORT_STATUSES),
  target_type: z.enum(REPORT_TARGET_TYPES),
  category: z.enum(REPORT_CATEGORIES),
  note: z.string().nullable(),
  reporter_actor_id: IdSchema,
  reporter_handle: z.string(),
  target_actor_id: IdSchema.nullable(),
  target_handle: z.string().nullable(),
  target_message_id: IdSchema.nullable(),
  target_conversation_id: IdSchema.nullable(),
  created_at: TimestampSchema,
  resolved_at: TimestampSchema.nullable(),
  resolved_by: z.string().nullable(),
  resolution_note: z.string().nullable(),
});
export const AdminReportSummarySchema = AdminReportBaseSchema;
export const AdminReportNoteSchema = z.object({
  id: IdSchema,
  admin_email: z.string(),
  note: z.string(),
  created_at: TimestampSchema,
});
export const AdminFileStateSchema = z.object({
  revision: z.string(),
  state: z.enum(["available", "taken_down", "purged", "unavailable"]),
  legal_hold: z.boolean(),
});
export const AdminFileResponseSchema = responseObject({ file: AdminFileStateSchema });
export const AdminReportDetailSchema = AdminReportBaseSchema.extend({
  evidence: z.record(z.string(), z.unknown()),
  evidence_file_ids: z.array(IdSchema),
  notes: z.array(AdminReportNoteSchema),
  file_actions: z.record(IdSchema, AdminFileStateSchema).optional(),
});
export const AdminReportListQuerySchema = PageQuerySchema.extend({
  status: z.enum(REPORT_STATUSES).optional(),
});
export const AdminReportListResponseSchema = responseObject({
  reports: z.array(AdminReportSummarySchema),
  next_cursor: NextCursorSchema,
  unreadable: z.int().min(0).optional(),
});
export const AdminReportResponseSchema = responseObject({ report: AdminReportDetailSchema });
export const AdminResolveReportRequestSchema = requestObject({
  status: z.enum(["actioned", "dismissed"]),
  note: z.string().max(2000).optional(),
  seen_status: z.enum(REPORT_STATUSES).optional(),
  seen_resolved_at: TimestampSchema.nullable().optional(),
});
export const AdminAddNoteRequestSchema = requestObject({ note: z.string().min(1).max(2000) });
export const AdminNoteResponseSchema = responseObject({ note: AdminReportNoteSchema });

const ReasonSchema = z.string().trim().min(3).max(1000);
export const ADMIN_REASONS = {
  account_check: "Your account is on hold while we check it is really yours.",
  harassment: "Your account broke Baoboo's rules on harassment or abuse.",
  spam: "Your account sent spam or unwanted messages in bulk.",
  illegal_content: "Your account shared content that the law does not allow.",
  underage: "Your account does not meet Baoboo's minimum age.",
  impersonation: "Your account pretended to be someone else.",
  other_rules: "Your account broke Baoboo's rules.",
} as const;
export type AdminReasonCode = keyof typeof ADMIN_REASONS;
export const ADMIN_REASON_CODES = Object.keys(ADMIN_REASONS) as [
  AdminReasonCode,
  ...AdminReasonCode[],
];
export const AdminUserActionRequestSchema = requestObject({
  action: z.enum(ADMIN_ACTIONS),
  reason: ReasonSchema,
  reason_code: z.enum(ADMIN_REASON_CODES).optional(),
  report_id: IdSchema.optional(),
  message: z.string().min(1).max(1000).optional(),
  seen_status: z.enum(ACCOUNT_STATUSES).optional(),
  seen_revision: z.string().length(64).optional(),
  deletion_choice: z.enum(LIFT_DELETION_CHOICES).optional(),
});
export const AdminUserActionResponseSchema = responseObject({
  master_user_id: IdSchema,
  status: z.enum(ACCOUNT_STATUSES),
  reply_template: z.string().optional(),
});

export const AdminDataRequestSchema = requestObject({
  kind: z.enum(["export", "delete"]),
  reason: ReasonSchema,
  identity_checked: z.literal(true),
});
export const AdminDataRequestResponseSchema = responseObject({
  kind: z.enum(["export", "delete"]),
  state: z.enum(["pending", "ready"]),
  deletion_due_at: TimestampSchema.optional(),
  reply_template: z.string(),
});
export const AdminDeleteMessageRequestSchema = requestObject({
  reason: ReasonSchema,
  report_id: IdSchema.optional(),
});
export const AdminDissolveGroupRequestSchema = requestObject({
  reason: ReasonSchema,
  report_id: IdSchema.optional(),
});
export const AdminTakedownFileRequestSchema = requestObject({
  reason: ReasonSchema,
  report_id: IdSchema.optional(),
  seen_revision: z.string().length(64).optional(),
  copyright: z.boolean().optional(),
  preserve_object: z.boolean().optional(),
});
export const TAKEDOWN_PURGE_AFTER_DAYS = 60;
export const AdminRestoreFileRequestSchema = requestObject({
  reason: ReasonSchema,
  report_id: IdSchema.optional(),
  seen_revision: z.string().length(64).optional(),
});
export const AdminPurgeFileRequestSchema = requestObject({
  reason: ReasonSchema,
  report_id: IdSchema.optional(),
  seen_revision: z.string().length(64).optional(),
  confirm: z.literal(true),
});
export const AdminOkResponseSchema = responseObject({ ok: z.literal(true) });
export const AdminTakedownFileResponseSchema = AdminOkResponseSchema.extend({
  object_preserved: z.boolean(),
});

export const AdminUserLookupQuerySchema = z.object({ q: z.string().min(1).max(320) });
export const AdminUserSchema = z.object({
  master_user_id: IdSchema,
  email: z.string(),
  status: z.enum(ACCOUNT_STATUSES),
  status_reason: z.string().nullable(),
  action_revision: z.string().length(64).optional(),
  created_at: TimestampSchema,
  human_actor_id: IdSchema,
  handle: z.string(),
  display_name: z.string(),
  agents: z.array(
    z.object({
      actor_id: IdSchema,
      handle: z.string(),
      display_name: z.string(),
      status: z.string(),
    }),
  ),
  reports_against: z.int().min(0),
  open_reports_against: z.int().min(0),
  deletion_due_at: TimestampSchema.nullable().optional(),
  deletion_requested_at: TimestampSchema.nullable(),
  kept_sanction: z.enum(["suspended", "banned"]).nullable(),
  can_keep_sanction: z.boolean(),
  sign_in_methods: z.array(SignInMethodSchema).optional(),
});
export const AdminUserLookupResponseSchema = responseObject({ users: z.array(AdminUserSchema) });

export const AuditEntrySchema = z.object({
  id: IdSchema,
  admin_email: z.string(),
  action: z.string(),
  target_type: z.string(),
  target_id: z.string(),
  report_id: IdSchema.nullable(),
  reason: z.string(),
  details: z.record(z.string(), z.unknown()),
  created_at: TimestampSchema,
});
export const AuditListQuerySchema = PageQuerySchema.extend({
  target_id: z.string().min(1).max(64).optional(),
  report_id: IdSchema.optional(),
  action: z.string().min(1).max(64).optional(),
  admin_email: z.string().min(1).max(320).optional(),
});
export const AuditListResponseSchema = responseObject({
  entries: z.array(AuditEntrySchema),
  next_cursor: NextCursorSchema,
});

export const AllowlistResponseSchema = responseObject({
  enabled: z.boolean(),
  entries: z.array(
    z.object({ entry: z.string(), added_by: z.string(), created_at: TimestampSchema }),
  ),
});
export const AllowlistAddRequestSchema = requestObject({
  entry: z.string().trim().min(3).max(320),
});
export const AllowlistModeRequestSchema = requestObject({ enabled: z.boolean() });

export const SharingPauseResponseSchema = responseObject({
  paused: z.boolean(),
  changed_at: TimestampSchema.nullable(),
  changed_by: z.string().nullable(),
});
export const SharingPauseRequestSchema = requestObject({ paused: z.boolean() });

export const EvidenceBundleSchema = z.object({
  v: z.literal(1),
  generated_at: TimestampSchema,
  generated_by: z.string(),
  report: AdminReportDetailSchema,
  files: z.array(
    z.object({
      id: IdSchema,
      filename: z.string(),
      mime: z.string(),
      size_bytes: z.number(),
      sha256: z.string().nullable(),
      uploader_actor_id: IdSchema,
      conversation_id: IdSchema.nullable(),
      created_at: TimestampSchema,
      status: z.string(),
      taken_down_at: TimestampSchema.nullable(),
      object_key: z.string().optional(),
      thumb_object_key: z.string().nullable().optional(),
      legal_hold: z.boolean().optional(),
      uploader_master_user_id: IdSchema.nullable().optional(),
      completed_at: TimestampSchema.nullable().optional(),
    }),
  ),
  accounts: z
    .array(
      z.object({
        actor_id: IdSchema,
        actor_type: z.string(),
        handle: z.string(),
        display_name: z.string().nullable(),
        master_user_id: IdSchema,
        email: z.string().nullable(),
        account_created_at: TimestampSchema.nullable(),
        role: z.string(),
      }),
    )
    .optional(),
  audit: z.array(AuditEntrySchema),
});

export const RUNTIME_SWITCH_NAMES = ["web_tab"] as const;
export const RuntimeSwitchNameSchema = z.enum(RUNTIME_SWITCH_NAMES);
export const RuntimeSwitchesResponseSchema = responseObject({
  switches: z.array(
    z.object({
      name: RuntimeSwitchNameSchema,
      env: z.boolean(),
      stopped: z.boolean(),
      on: z.boolean(),
    }),
  ),
});
export const RuntimeSwitchSetRequestSchema = requestObject({ stopped: z.boolean() });

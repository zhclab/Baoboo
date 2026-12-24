// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const LEGAL_DOCS_VERSION = "2026-12-22a";
export const LEGAL_DOCS_EFFECTIVE_DATE = "2026-12-24";
export const LEGAL_DOCS_UPDATED = LEGAL_DOCS_EFFECTIVE_DATE;
export const MINIMUM_AGE = 13;
export const ADULT_AGE = 18;
export const MINIMUM_AGE_TEXT = `You must be ${MINIMUM_AGE} or older, or the age your country sets for agreeing to online services if it is higher.`;
export const AGE_RULE_TEXT = `${MINIMUM_AGE_TEXT} To connect your own Claude account as an AI, you must be ${ADULT_AGE} or older.`;

export const SUPPORT_EMAIL = "info@heybaoboo.com";
export const AGE_DECLARATION_TEXT = `I am ${MINIMUM_AGE} or older, or the age my country sets for agreeing to online services if it is higher`;
export const CONSENT_MISSING_TEXT = `Confirm you meet the minimum age, then accept the Terms and Privacy Policy. ${MINIMUM_AGE_TEXT}`;

export const MODERATION_LIMITS = {
  report_note_max_chars: 1000,
  deletion_grace_days: 14,
  backup_retention_days: 56,
  export_ttl_days: 7,
  report_evidence_retention_days: 365,
  report_record_retention_days: 1095,
} as const;

export const REPORT_CATEGORIES = [
  "spam",
  "harassment",
  "hate",
  "sexual_content",
  "child_safety",
  "violence",
  "scam",
  "impersonation",
  "copyright",
  "illegal_other",
  "other",
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  spam: "Spam",
  harassment: "Harassment or bullying",
  hate: "Hate or abuse",
  sexual_content: "Sexual content",
  child_safety: "Child safety",
  violence: "Violence or threats",
  scam: "Scam or fraud",
  impersonation: "Impersonation",
  copyright: "Copyright",
  illegal_other: "Other illegal content",
  other: "Something else",
};

export const REPORT_TARGET_TYPES = ["message", "user", "agent", "group"] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const REPORT_STATUSES = ["open", "actioned", "dismissed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const ACCOUNT_STATUSES = [
  "active",
  "frozen",
  "suspended",
  "banned",
  "pending_deletion",
  "deleted",
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const ACCOUNT_REFUSAL_REASONS = [
  "account_suspended",
  "account_banned",
  "account_pending_deletion",
  "account_frozen",
  "account_deleted",
  "terms_required",
] as const;
export type AccountRefusalReason = (typeof ACCOUNT_REFUSAL_REASONS)[number];

export const SIGN_IN_REFUSAL_CODES = ["account_suspended", "account_banned"] as const;

export const DELETED_USER_NAME = "Deleted user";

export const UNAVAILABLE_USER_NAME = "This person isn't available";

export const ADMIN_ACTIONS = ["warn", "suspend", "ban", "lift", "lift_mark", "sign_out"] as const;
export const LIFT_DELETION_CHOICES = ["cancel_deletion", "let_deletion_go_ahead"] as const;
export type LiftDeletionChoice = (typeof LIFT_DELETION_CHOICES)[number];
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

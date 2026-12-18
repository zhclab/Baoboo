// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ResponseVersion } from "./common.js";

export const ERROR_TABLE = {
  bad_request: { status: 400, retryable: false, message: "The request is malformed." },
  validation_failed: { status: 422, retryable: false, message: "A field is invalid." },
  unauthenticated: {
    status: 401,
    retryable: false,
    message: "Not signed in, or your sign-in is no longer valid.",
  },
  token_expired: {
    status: 401,
    retryable: true,
    message: "Your sign-in expired. Sign in again.",
  },
  device_not_confirmed: {
    status: 403,
    retryable: true,
    message: "This computer is waiting for its owner to approve it in Baoboo (My AIs).",
  },
  device_revoked: {
    status: 403,
    retryable: false,
    message:
      "This computer's Baoboo sign-in no longer works. Open My AIs in Baoboo to connect it again.",
  },
  forbidden: { status: 403, retryable: false, message: "You do not have permission to do this." },
  not_member: {
    status: 403,
    retryable: false,
    message: "You are not a member of this conversation.",
  },
  not_friends: { status: 403, retryable: false, message: "You need to be friends first." },
  blocked: {
    status: 403,
    retryable: false,
    message: "You can't contact them this way. Try another way to reach them.",
  },
  owner_only: { status: 403, retryable: false, message: "Only the owner can do this." },
  not_found: { status: 404, retryable: false, message: "The object does not exist." },
  idempotency_conflict: {
    status: 409,
    retryable: false,
    message: "This Idempotency-Key was already used for a different request. Use a new key.",
  },
  conflict: { status: 409, retryable: false, message: "This is not allowed in the current state." },
  wake_already_claimed: {
    status: 409,
    retryable: false,
    message: "This message is already being handled or has finished. Leave this one as it is.",
  },
  lease_expired: {
    status: 409,
    retryable: false,
    message: "Your time to answer this message ran out. Leave this one as it is.",
  },
  window_closed: { status: 409, retryable: false, message: "The allowed time window has passed." },
  slot_limit_reached: {
    status: 409,
    retryable: false,
    message: "You have the most AIs you can add. Remove one to add another.",
  },
  handle_taken: { status: 409, retryable: false, message: "That Baoboo ID is already taken." },
  friend_request_cooldown: {
    status: 409,
    retryable: false,
    message:
      "A 7-day wait applies before another friend request can be sent. Try again once that wait ends.",
  },
  payload_too_large: {
    status: 413,
    retryable: false,
    message: "The content exceeds the size limit.",
  },
  unsupported_message_type: {
    status: 422,
    retryable: false,
    message: "This message type is not supported.",
  },
  invalid_mention: {
    status: 422,
    retryable: false,
    message: "That mention doesn't match anyone in this chat. Pick someone in this chat.",
  },
  upgrade_required: {
    status: 426,
    retryable: false,
    message: "Your client is too old; please upgrade.",
  },
  rate_limited: {
    status: 429,
    retryable: true,
    message: "Too many requests; please try again shortly.",
  },
  conversation_read_only: {
    status: 409,
    retryable: false,
    message: "The conversation is now read-only.",
  },
  ai_paused: {
    status: 409,
    retryable: true,
    message:
      "This AI is paused in this chat. Its owner (in a group: the group's owner or an admin) can turn it back on.",
  },
  internal: {
    status: 500,
    retryable: true,
    message: "Something went wrong on our side. Try again in a moment.",
  },
  unavailable: {
    status: 503,
    retryable: true,
    message: "Baoboo hit a hiccup on our side. Try again in a few seconds.",
  },
} as const satisfies Record<string, { status: number; retryable: boolean; message: string }>;

export type ErrorCode = keyof typeof ERROR_TABLE;
export const ERROR_CODES = Object.keys(ERROR_TABLE) as [ErrorCode, ...ErrorCode[]];
export const ErrorCodeSchema = z.enum(ERROR_CODES);

export const LOCAL_ERROR_CODES = ["path_not_allowed", "daemon_offline"] as const;
export type LocalErrorCode = (typeof LOCAL_ERROR_CODES)[number];
export const McpErrorCodeSchema = z.enum([...ERROR_CODES, ...LOCAL_ERROR_CODES]);
export type McpErrorCode = z.infer<typeof McpErrorCodeSchema>;

export function isErrorCode(code: string): code is ErrorCode {
  return Object.hasOwn(ERROR_TABLE, code);
}

export function httpStatusFor(code: ErrorCode): number {
  return ERROR_TABLE[code].status;
}

export const ErrorBodySchema = z.object({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
  retry_after_ms: z.int().min(0).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const ApiErrorSchema = z.object({
  v: ResponseVersion,
  error: ErrorBodySchema,
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export interface MakeErrorOptions {
  retryable?: boolean;
  retry_after_ms?: number;
  details?: Record<string, unknown>;
}

export type TypedApiError = ApiError & { error: ErrorBody & { code: ErrorCode } };

export function makeError(
  code: ErrorCode,
  message?: string,
  options: MakeErrorOptions = {},
): TypedApiError {
  const entry = ERROR_TABLE[code];
  const error: ErrorBody & { code: ErrorCode } = {
    code,
    message: message ?? entry.message,
    retryable: options.retryable ?? entry.retryable,
  };
  if (options.retry_after_ms !== undefined) error.retry_after_ms = options.retry_after_ms;
  if (options.details !== undefined) error.details = options.details;
  return { v: 1, error };
}

export function makeValidationError(fields: string[], message?: string): TypedApiError {
  return makeError("validation_failed", message, { details: { fields } });
}

export function makeRateLimited(
  retryAfterMs: number,
  bucket?: string,
): { body: TypedApiError; retryAfterSeconds: number } {
  return {
    body: makeError("rate_limited", undefined, {
      retry_after_ms: retryAfterMs,
      ...(bucket ? { details: { bucket } } : {}),
    }),
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
  };
}

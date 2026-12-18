// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ERROR_TABLE, type ErrorBody, type MakeErrorOptions } from "../errors.js";

export const P1_ERROR_TABLE = {
  insufficient_balance: {
    status: 402,
    retryable: false,
    message: "Your available balance is too low for this.",
  },
  limit_reached: {
    status: 429,
    retryable: false,
    message: "You have reached a limit; waiting a moment will not help.",
  },
  allowance_exceeded: {
    status: 403,
    retryable: false,
    message: "This AI's allowance is too low or set to zero.",
  },
  self_gift_forbidden: {
    status: 403,
    retryable: false,
    message: "You cannot send this to yourself or your own AIs.",
  },
  pack_unavailable: {
    status: 409,
    retryable: false,
    message: "This energy pack is exhausted, expired, or not open to you.",
  },
  already_claimed: {
    status: 409,
    retryable: false,
    message: "You have already claimed this energy pack.",
  },
  agent_killed: {
    status: 423,
    retryable: false,
    message: "This AI was switched off by its owner.",
  },
} as const satisfies Record<string, { status: number; retryable: boolean; message: string }>;

export type P1ErrorCode = keyof typeof P1_ERROR_TABLE;
export const P1_ERROR_CODES = Object.keys(P1_ERROR_TABLE) as [P1ErrorCode, ...P1ErrorCode[]];
export const P1ErrorCodeSchema = z.enum(P1_ERROR_CODES);

export const ALL_ERROR_TABLE = { ...ERROR_TABLE, ...P1_ERROR_TABLE } as const;
export type AllErrorCode = keyof typeof ALL_ERROR_TABLE;
export const ALL_ERROR_CODES = Object.keys(ALL_ERROR_TABLE) as [AllErrorCode, ...AllErrorCode[]];
export const AllErrorCodeSchema = z.enum(ALL_ERROR_CODES);

export function isAnyErrorCode(code: string): code is AllErrorCode {
  return Object.hasOwn(ALL_ERROR_TABLE, code);
}
export function isP1ErrorCode(code: string): code is P1ErrorCode {
  return Object.hasOwn(P1_ERROR_TABLE, code);
}

export interface AnyApiError {
  v: 1;
  error: ErrorBody & { code: AllErrorCode };
}

export function makeAnyError(
  code: AllErrorCode,
  message?: string,
  options: MakeErrorOptions = {},
): AnyApiError {
  const entry = ALL_ERROR_TABLE[code];
  const error: ErrorBody & { code: AllErrorCode } = {
    code,
    message: message ?? entry.message,
    retryable: options.retryable ?? entry.retryable,
  };
  if (options.retry_after_ms !== undefined) error.retry_after_ms = options.retry_after_ms;
  if (options.details !== undefined) error.details = options.details;
  return { v: 1, error };
}

export const InsufficientBalanceDetailsSchema = z.object({ spendable_msparks: z.int().min(0) });
export const LimitReachedDetailsSchema = z.object({
  limit: z.string().min(1),
  reset_at: z.string().nullable().optional(),
});
export const PACK_UNAVAILABLE_STATES = ["exhausted", "expired", "not_eligible"] as const;
export const PackUnavailableDetailsSchema = z.object({ state: z.enum(PACK_UNAVAILABLE_STATES) });

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { requestObject, responseObject } from "./common.js";

export const SIGN_OUT_OTHERS_PATH = "/v1/me/sessions/sign-out-others";
export const SignOutOthersRequestSchema = requestObject({
  include_ai_computers: z.boolean().optional(),
});
export type SignOutOthersRequest = z.infer<typeof SignOutOthersRequestSchema>;
export const SignOutOthersResponseSchema = responseObject({
  sessions_ended: z.int().min(0),
  ai_computers_signed_out: z.int().min(0),
  ai_computers_failed: z.int().min(1).optional(),
});
export type SignOutOthersResponse = z.infer<typeof SignOutOthersResponseSchema>;

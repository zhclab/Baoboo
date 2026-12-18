// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { requestObject, responseObject } from "./common.js";
import { defineRoute } from "./route-def.js";

export const SIGN_IN_METHODS_PATH = "/v1/me/sign-in-methods";
export const signInMethodPath = (id: string) => `${SIGN_IN_METHODS_PATH}/${encodeURIComponent(id)}`;

export const SignInMethodSchema = z.object({
  id: z.string().min(1).max(64),
  provider: z.string().min(1).max(32),
  label: z.string().min(1).max(64),
  email: z.string().max(320).nullable(),
  added_at: z.string(),
  first: z.boolean(),
});
export type SignInMethod = z.infer<typeof SignInMethodSchema>;

export const SignInMethodsResponseSchema = responseObject({
  methods: z.array(SignInMethodSchema),
});
export type SignInMethodsResponse = z.infer<typeof SignInMethodsResponseSchema>;

export const RemoveSignInMethodResponseSchema = responseObject({
  methods: z.array(SignInMethodSchema),
  sessions_ended: z.int().min(0),
});
export type RemoveSignInMethodResponse = z.infer<typeof RemoveSignInMethodResponseSchema>;

export const adminSignInMethodPath = (masterUserId: string, methodId: string) =>
  `/v1/admin/users/${encodeURIComponent(masterUserId)}/sign-in-methods/${encodeURIComponent(methodId)}`;
export const AdminRemoveSignInMethodRequestSchema = requestObject({
  reason: z.string().trim().min(3).max(1000),
  include_ai_computers: z.boolean().optional(),
});
export type AdminRemoveSignInMethodRequest = z.infer<typeof AdminRemoveSignInMethodRequestSchema>;
export const AdminRemoveSignInMethodResponseSchema = responseObject({
  methods: z.array(SignInMethodSchema),
  sessions_ended: z.int().min(0),
  ai_computers_signed_out: z.int().min(0),
});
export type AdminRemoveSignInMethodResponse = z.infer<typeof AdminRemoveSignInMethodResponseSchema>;

export const SIGN_IN_METHOD_REMOVE_FRESH_MS = 15 * 60_000;

const MethodIdSchema = z.string().min(1).max(64);

export const SIGN_IN_METHOD_ROUTES = {
  sign_in_methods_list: defineRoute({
    method: "GET",
    path: SIGN_IN_METHODS_PATH,
    auth: "owner",
    idempotent: "natural",
    section: "sign-in methods",
    note: "The owner's own sign-in methods, oldest first.",
    responses: { 200: SignInMethodsResponseSchema },
    errors: [],
  }),
  sign_in_methods_remove: defineRoute({
    method: "DELETE",
    path: `${SIGN_IN_METHODS_PATH}/{id}`,
    auth: "owner",
    idempotent: "natural",
    section: "sign-in methods",
    note: "Removes one method and ends every other session; the owner is told. The last and the first method cannot be removed (conflict); a sign-in older than SIGN_IN_METHOD_REMOVE_FRESH_MS must be renewed first (forbidden).",
    params: z.object({ id: MethodIdSchema }),
    responses: { 200: RemoveSignInMethodResponseSchema },
    errors: ["not_found", "conflict", "forbidden"],
  }),
} as const;

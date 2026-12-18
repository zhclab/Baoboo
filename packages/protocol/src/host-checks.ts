// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { RequestVersion, TimestampSchema } from "./common.js";
import type { RouteDef } from "./route-def.js";
import { BindingHostSchema } from "./session/host.js";

export const HOST_CHECK_LIMITS = {
  maxNewKinds: 20,
  maxKindLength: 64,
  maxVersionLength: 64,
  maxDetailLength: 64,
  maxRowsPerDevice: 20,
} as const;

export const HOST_CHECK_RESULTS = [
  "passed",
  "failed",
  "format_not_learned",
  "could_not_run",
] as const;
export const HostCheckResultSchema = z.enum(HOST_CHECK_RESULTS);
export type HostCheckResult = z.infer<typeof HostCheckResultSchema>;

export const HostKindNameSchema = z
  .string()
  .max(HOST_CHECK_LIMITS.maxKindLength)
  .regex(/^[a-z][a-z0-9_-]*$/, "a kind is a lower-case name");

export const HostVersionSchema = z
  .string()
  .min(1)
  .max(HOST_CHECK_LIMITS.maxVersionLength)
  .regex(/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/, "a version number");

export const HostCheckReportSchema = z.strictObject({
  v: RequestVersion,
  host: BindingHostSchema,
  version: HostVersionSchema,
  result: HostCheckResultSchema,
  detail: z
    .string()
    .max(HOST_CHECK_LIMITS.maxDetailLength)
    .regex(/^[a-z][a-z0-9_.:-]*$/, "a reason code")
    .nullable()
    .default(null),
  new_kinds: z
    .array(HostKindNameSchema)
    .max(HOST_CHECK_LIMITS.maxNewKinds)
    .refine((a) => new Set(a).size === a.length, "kinds must not repeat")
    .default([]),
  revocations_known: z.boolean().nullable().default(null),
  revocations_as_of: TimestampSchema.nullable().default(null),
});
export type HostCheckReport = z.infer<typeof HostCheckReportSchema>;
export type HostCheckReportInput = z.input<typeof HostCheckReportSchema>;

export const HostCheckReportResponseSchema = z.strictObject({
  v: z.literal(1),
  accepted: z.literal(true),
});
export type HostCheckReportResponse = z.infer<typeof HostCheckReportResponseSchema>;

export const HOST_CHECK_ROUTE = "/v1/host-checks";

export const HOST_CHECK_ROUTES = {
  host_checks_put: {
    method: "PUT",
    path: HOST_CHECK_ROUTE,
    auth: "agent",
    idempotent: "natural",
    section: "host checks",
    note: "Device token only. One row per computer (the token's device), host and version; a repeat replaces it. Grants nothing.",
    body: HostCheckReportSchema,
    responses: { 200: HostCheckReportResponseSchema },
    errors: ["validation_failed"],
  },
} as const satisfies Record<string, RouteDef>;

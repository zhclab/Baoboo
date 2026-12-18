// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema } from "./common.js";
import type { ErrorCode } from "./errors.js";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export type AuthKind = "none" | "owner" | "agent" | "either";
export type Idempotency = "key" | "client_msg_id" | "natural" | false;

export interface RouteDef {
  method: HttpMethod;
  path: string;
  auth: AuthKind;
  idempotent: Idempotency;
  section: string;
  note?: string;
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  responses: Readonly<Record<number, z.ZodType | null>>;
  errors: readonly ErrorCode[];
}

export function defineRoute<const R extends RouteDef>(route: R): R {
  return route;
}

export const idParam = z.object({ id: IdSchema });

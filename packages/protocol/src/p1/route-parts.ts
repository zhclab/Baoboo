// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema } from "../common.js";
import { type AuthKind, type Idempotency, type RouteDef } from "../route-def.js";
import type { AllErrorCode } from "./errors.js";
import type { P1Feature } from "./features.js";

export interface P1RouteDef extends Omit<RouteDef, "errors"> {
  errors: readonly AllErrorCode[];
  feature: P1Feature;
}

export function defineRoute<const R extends P1RouteDef>(route: R): R {
  return route;
}

export const idParam = z.object({ id: IdSchema });
export const momentCommentParams = z.object({ id: IdSchema, cid: IdSchema });
export const agentScheduleParams = z.object({ id: IdSchema, sid: IdSchema });
export const agentConnectorParams = z.object({ id: IdSchema, cid: IdSchema });
export const noContent = { 204: null } as const;
export const natural: Idempotency = "natural";
export const key: Idempotency = "key";
export const either: AuthKind = "either";
export const owner: AuthKind = "owner";

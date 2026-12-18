// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

export const MSPARKS_PER_SPARK = 1000;

export const MsparksSchema = z.int().min(0);
export const SignedMsparksSchema = z.int();
export const WholeSparkMsparksSchema = MsparksSchema.refine(
  (n) => n % MSPARKS_PER_SPARK === 0,
  "amount must be a whole number of Sparks (a multiple of 1000 msparks)",
);

export function isWholeSpark(msparks: number): boolean {
  return Number.isSafeInteger(msparks) && msparks % MSPARKS_PER_SPARK === 0;
}

export function sparksToMsparks(sparks: number): number {
  if (!Number.isSafeInteger(sparks)) throw new RangeError("sparks must be an integer");
  const n = sparks * MSPARKS_PER_SPARK;
  if (!Number.isSafeInteger(n)) throw new RangeError("amount exceeds 2^53");
  return n;
}

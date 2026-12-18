// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

const Str = z.string();
const NonEmpty = z.string().min(1);
const Version = z.literal(2);
const Timeout = z.number().int().min(1).max(600);

export const RepinRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("repin"),
  nonce: NonEmpty,
  key_dir: Str,
  doc: Str,
  timeout_s: Timeout,
});
export const DescribeRepinRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("describe_repin"),
  nonce: Str.optional(),
  doc: Str,
  key_dir: Str.optional(),
});
export const REPIN_OPS = ["repin", "describe_repin"] as const;

export const REPIN_ENVELOPE_FIELDS = {
  repin: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["nonce", true],
    key_dir: ["string", true],
    doc: ["string", true],
    timeout_s: ["timeout", true],
  },
  describe_repin: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    doc: ["string", true],
    key_dir: ["string", false],
  },
} as const;

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type HelperSignature =
  | { signed: false; why?: string }
  | {
      signed: true;
      verified?: boolean;
      adhoc: boolean;
      runtime: boolean;
      leaf?: string;
      timestamp: boolean;
      teamId?: string;
    };
export function isDeveloperId(identity: unknown): boolean;
export function parseCodesign(
  out: string,
): Omit<Extract<HelperSignature, { signed: true }>, "signed" | "verified">;
export function readHelperSignature(file: string): HelperSignature;
export function shippedHelperFindings(
  sig: HelperSignature,
  o?: { adhocFallback?: boolean },
): string[];

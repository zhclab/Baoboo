// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export function canonicalKey(k: unknown): string | undefined;
export function sameKeyListed(k: string, list: readonly string[]): boolean;
export function watchKeysOf(raw: unknown, release: readonly string[]): string[];

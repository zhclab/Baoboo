// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const RETENTION_DAYS = {
  inbox_events: 30,
} as const;
export type RetentionKey = keyof typeof RETENTION_DAYS;

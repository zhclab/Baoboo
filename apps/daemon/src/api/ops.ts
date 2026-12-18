// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { ApiClient } from "./client.js";

export interface UsageReportAnswer {
  accepted?: number;
  duplicates?: number;
  rejected?: Array<{ id: string | null; reason: string }>;
}

export async function reportUsage(api: ApiClient, records: unknown[]): Promise<UsageReportAnswer> {
  const res = await api.request("POST", "/v1/usage/report", {
    body: { v: 1, records },
    maxRetries: 0,
  });
  return res.data as UsageReportAnswer;
}

export async function putLiveStats(api: ApiClient, sample: object): Promise<void> {
  await api.request("PUT", "/v1/stats/live", { body: { v: 1, ...sample }, maxRetries: 0 });
}

const schedulesPath = (actorId: string): string =>
  `/v1/agents/${encodeURIComponent(actorId)}/schedules`;




// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { z } from "zod";
import type { AiStatusDevicePhaseSchema } from "@baoboo/protocol";

export type DevicePhase = z.infer<typeof AiStatusDevicePhaseSchema>;

export interface StatusReport {
  phase: DevicePhase;
  reason?: string;
  detail?: string;
  resets_at?: string;
}

export interface StatusSink {
  post(wakeId: string, report: StatusReport): Promise<void | "gone" | "failed">;
}

export interface HostObservation {
  accepted?: boolean;
  turnStarted?: boolean;
  replying?: boolean;
  approval?: "exact" | "inferred";
  busy?: boolean;
  failure?: StatusReport;
}

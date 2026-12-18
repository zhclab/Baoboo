// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { ExtraTool } from "./types.js";
import { scheduleTools } from "../../../scripts/lib/public-stubs/schedule.js";
import { usageTools } from "../../../scripts/lib/public-stubs/usage.js";
import { sessionTools } from "../../session-bind/bind-tools.js";
import { resendTools } from "./resend.js";
import { teamSessionTools } from "../../team/session-tools.js";
import { gateTeamTools } from "../../team/release-switch.js";

export const extraTools: ExtraTool[] = [
  ...usageTools,
  ...scheduleTools,
  ...sessionTools,
  ...resendTools,
  ...gateTeamTools(teamSessionTools),
];
export type { ExtraTool } from "./types.js";

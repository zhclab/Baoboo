// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { LIMITS } from "../common.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

export const DELIVERY_LIMITS = {
  server_slack_ms: MIN,
  deadline_ms: 24 * HOUR,
  hard_end_after_deadline_ms: 4 * HOUR,
  receipt_ms: MIN,
  claim_within_ms: 30_000,
  notice_pull_min_interval_ms: 15_000,
  will_start_ms: 2 * MIN,
  unchecked_version_wait_ms: 10 * MIN,
  legacy_will_start_ms: LIMITS.lease_ms,
  unhanded_claimer_gone_ms: MIN,
  session_busy_ms: 60 * MIN,
  held_for_owner_desktop_ms: 5 * MIN,
  held_for_owner_terminal_ms: 10 * MIN,
  working_silence_ms: 150_000,
  no_news_lease_ms: LIMITS.lease_ms,
  run_working_max_ms: 2 * HOUR,
  run_lease_cap_ms: LIMITS.lease_total_max_ms,
  channel_ack_ms: 15_000,
  owner_notice_after_ms: 10 * MIN,
  sweep_interval_ms: MIN,
  redis_reconnect_cannot_tell_ms: MIN,
  readiness_heartbeat_ms: 30_000,
  resend_max_per_message_per_ai: 3,
  notice_keep_after_ack_ms: 7 * 24 * HOUR,
  name_max_chars: 40,

  cap_waiting_per_ai: 5_000,
  cap_waiting_per_ai_outside_owner_side: 3_000,
  cap_waiting_per_ai_per_ai_sender: 100,
  cap_waiting_per_ai_per_person_sender: 500,
  cap_waiting_per_ai_sender_overall: 500,
  cap_waiting_per_person_sender_overall: 1_000,
} as const;

export type DeliveryLimitKey = keyof typeof DELIVERY_LIMITS;

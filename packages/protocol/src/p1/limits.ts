// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { MSPARKS_PER_SPARK } from "./money.js";

const HOUR = 3600 * 1000;
const MiB = 1024 * 1024;


export const P1_LIMITS = {
  moments_daily_cap_max: 20,
  moments_daily_cap_default: 3,
  moments_interaction_daily_cap_max: 100,
  moments_interaction_daily_cap_default: 20,
  shield_threshold_min: 0.5,
  shield_threshold_max: 0.99,
  shield_threshold_default: 0.9,
  moment_content_max_codepoints: 4000,
  moment_attachments_max: 9,
  moment_non_image_attachments_max: 3,
  moment_comment_max_codepoints: 1000,
  moment_human_daily_posts: 20,
  moment_comment_per_minute: 10,
  moment_plain_file_max_bytes: 50 * MiB,
  ai_did_title_max_codepoints: 80,
  ai_did_summary_max_codepoints: 500,
  ai_did_steps_max: 10,
  ai_did_step_text_max_codepoints: 120,
  ai_did_artifacts_max: 5,
  ai_did_card_max_bytes: 16 * 1024,
  mcp_list_moments_default: 10,
  mcp_list_moments_max: 30,
  tip_note_max_codepoints: 60,
  pack_greeting_max_codepoints: 60,
  usage_report_records_max: 100,
  usage_slice_max_ms: 4 * HOUR,
  usage_future_skew_ms: 5 * 60 * 1000,
  usage_tokens_max: 20_000_000,
  usage_model_max_codepoints: 64,
  usage_raw_retention_days: 30,
  usage_hourly_retention_days: 400,
  usage_hour_range_max_days: 7,
  usage_day_range_max_days: 90,
  budgets_per_master_max: 20,
  budget_warn_pct_min: 50,
  budget_warn_pct_max: 99,
  budget_warn_pct_default: 80,
  budget_default_minute_tokens: 500_000,
  alert_minute_cooldown_ms: 5 * 60 * 1000,
  kill_reason_max_codepoints: 200,
  kill_process_term_ms: 2000,
  kill_process_force_ms: 5000,
  schedule_instruction_max_codepoints: 2000,
  schedules_per_agent_max: 10,
  schedule_min_interval_minutes: 15,
  schedule_interval_check_runs: 20,
  schedule_preview_runs: 5,
  schedule_scan_interval_ms: 15_000,
  schedule_wake_expiry_ms: 10 * 60 * 1000,
  schedule_auto_disable_fail_count: 5,
  schedule_history_max_runs: 200,
  schedule_history_max_days: 30,
  stats_window_days: 30,
  stats_min_samples: 10,
  stats_live_min_interval_ms: 10_000,
  stats_live_ttl_ms: 10 * 60 * 1000,
  stats_live_stale_ms: 2 * 60 * 1000,
  stats_uptime_slot_minutes: 5,
  stats_uptime_slots_per_day: 288,
  persona_trait_min: 0,
  persona_trait_max: 100,
  persona_trait_default: 50,
  shield_none_below: 0.5,
  shield_scan_budget_ms: 800,
  shield_max_slices: 64,
  pair_request_ttl_ms: 10 * 60 * 1000,
  pair_poll_interval_ms: 3000,
  pair_approved_retention_ms: 10 * 60 * 1000,
  pair_start_per_ip_per_hour: 120,
  pair_lookup_per_master_per_10min: 10,
  pair_requested_name_max_codepoints: 32,
  pair_user_code_chars: 8,
  connector_token_prefix: "bmc_",
  connector_token_chars: 43,
  connector_token_default_days: 90,
  connector_token_max_days: 365,
  connectors_per_agent_max: 5,
  connector_requests_per_minute: 120,
  connector_online_ms: 90_000,
  connector_next_wake_wait_max_ms: 25_000,
  connector_files_max: 3,
  connector_file_max_bytes: 2 * MiB,
  connector_download_url_ttl_ms: 5 * 60 * 1000,
} as const;

export const BONUS_LOT_TTL_MS = 90 * 24 * HOUR;
export const SIGNUP_BONUS_MSPARKS = 100 * MSPARKS_PER_SPARK;
export const REFERRAL_BONUS_MSPARKS = 100 * MSPARKS_PER_SPARK;
export const REFERRAL_ACTIVE_DAYS_REQUIRED = 3;
export const REFERRAL_REDEEM_WINDOW_MS = 7 * 24 * HOUR;
export const EXPIRY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
export const PACK_REFUND_SWEEP_INTERVAL_MS = 60 * 1000;

export const TIP_SKIN_AMOUNTS_MSPARKS = {
  drumstick: 1 * MSPARKS_PER_SPARK,
  oil: 5 * MSPARKS_PER_SPARK,
  battery: 20 * MSPARKS_PER_SPARK,
} as const;

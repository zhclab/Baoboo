// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AiStatusDevicePhase } from "./index.js";

export const HOST_FAILURE_REASONS = [
  "host_missing",
  "host_unchecked",
  "signed_out",
  "usage_exhausted",
  "rate_limited",
  "model_unavailable",
  "model_refused",
  "no_network",
  "provider_down",
  "host_config",
  "hook_blocked",
  "host_needs_setup",
  "disk_full",
  "host_stopped",
  "timeout",
  "host_error",
  "run_options_refused",
  "host_paused",
] as const;
export type HostFailureReason = (typeof HOST_FAILURE_REASONS)[number];

export interface HostFailureInfo {
  phase: Extract<AiStatusDevicePhase, "error" | "unreachable" | "provider_limit" | "queued">;
  full: string;
  ownerFix: string;
  heals: boolean;
  resend: "now" | "after_fix";
  blocksHost: boolean;
}

export const HOST_FAILURES: Readonly<Record<HostFailureReason, HostFailureInfo>> = {
  host_missing: {
    phase: "unreachable",
    full: "Baoboo can't find the AI's app on its computer.",
    ownerFix:
      "Check that the AI's app opens on this computer. Install it if needed, then run baoboo doctor.",
    heals: false,
    resend: "after_fix",
    blocksHost: false,
  },
  host_unchecked: {
    phase: "error",
    full: "Baoboo hasn't cleared this version of the AI's app.",
    ownerFix:
      "If Baoboo says it's checking this version, keep it open. Otherwise, run baoboo doctor on this computer.",
    heals: false,
    resend: "after_fix",
    blocksHost: true,
  },
  signed_out: {
    phase: "unreachable",
    full: "The AI's app couldn't use its sign-in.",
    ownerFix: "Check the account and access in the AI's app.",
    heals: false,
    resend: "after_fix",
    blocksHost: true,
  },
  usage_exhausted: {
    phase: "provider_limit",
    full: "The AI service account this AI uses hit a usage or billing limit.",
    ownerFix:
      "Check usage and billing in the AI service account you connected. If it shows a reset time, try again after that.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  rate_limited: {
    phase: "provider_limit",
    full: "The app this AI answers from is busy or has hit a limit.",
    ownerFix:
      "Try later, or follow any wait time the app gives. If it keeps happening, check the AI's account for limits.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  model_unavailable: {
    phase: "error",
    full: "The AI's app is set to a model it can't use.",
    ownerFix: "Choose a model this account can use in the AI's app settings, then try again.",
    heals: false,
    resend: "after_fix",
    blocksHost: true,
  },
  model_refused: {
    phase: "error",
    full: "The AI's model declined to answer this message.",
    ownerFix: "The model declined this request. Rewording the message may help.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  no_network: {
    phase: "error",
    full: "The AI's computer could not reach its AI service.",
    ownerFix: "Check this computer's internet connection or proxy settings.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  provider_down: {
    phase: "error",
    full: "The AI's service had a problem on its side.",
    ownerFix: "Nothing to do on this computer: try again later.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  host_config: {
    phase: "error",
    full: "The AI's app is not set up correctly on its computer.",
    ownerFix:
      "If the app's error is shown, follow it. If macOS blocked a folder, turn Baoboo on in System Settings > Privacy & Security > Files and Folders. If you started it from Terminal, turn on Terminal there. Otherwise open the AI's app on this computer and check what it reports.",
    heals: false,
    resend: "after_fix",
    blocksHost: true,
  },
  hook_blocked: {
    phase: "error",
    full: "A setting on the AI's computer stopped this message.",
    ownerFix:
      "Check which automation stopped the request. If it blocked the request by mistake, ask whoever manages it to review it. If the block is fixed, ask the sender to try again.",
    heals: false,
    resend: "after_fix",
    blocksHost: false,
  },
  host_needs_setup: {
    phase: "error",
    full: "The AI's app is waiting for a setup step on its computer.",
    ownerFix: "Open the AI's app. Follow any setup, terms or update step it asks for.",
    heals: false,
    resend: "after_fix",
    blocksHost: true,
  },
  disk_full: {
    phase: "error",
    full: "The AI's computer is out of disk space.",
    ownerFix: "Free some disk space on this computer.",
    heals: false,
    resend: "after_fix",
    blocksHost: false,
  },
  host_stopped: {
    phase: "error",
    full: "The AI's app was stopped before it finished.",
    ownerFix:
      "Something on this computer stopped the AI's app. Try a question of your own; if it repeats, run baoboo doctor.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  timeout: {
    phase: "error",
    full: "The AI ran out of time before it finished.",
    ownerFix: "Try again; if it repeats, check that the AI's app works when you open it yourself.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  host_paused: {
    phase: "error",
    full: "The AI's app is resting for a few minutes after two failed tries.",
    ownerFix: "Nothing to do now. It tries again by itself in a few minutes.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  host_error: {
    phase: "error",
    full: "The AI's app reported an error.",
    ownerFix:
      "Try again. If it keeps failing, open the AI's app on this computer and check what it reports.",
    heals: true,
    resend: "now",
    blocksHost: false,
  },
  run_options_refused: {
    phase: "error",
    full: "The AI's computer is set to start it with extra options that are not allowed for other people's messages.",
    ownerFix:
      "On the AI's computer, open Baoboo's config.yaml. Delete the extra launch options in this AI's cli_args (a model or an effort may stay). Then try again. Stuck? Email info@heybaoboo.com.",
    heals: false,
    resend: "after_fix",
    blocksHost: false,
  },
};

export function isHostFailureReason(r: string | null | undefined): r is HostFailureReason {
  return typeof r === "string" && Object.hasOwn(HOST_FAILURES, r);
}

export const NON_HEALING_HOST_FAILURES = HOST_FAILURE_REASONS.filter(
  (r) => !HOST_FAILURES[r].heals,
);

export const BLOCKING_HOST_FAILURES = HOST_FAILURE_REASONS.filter(
  (r) => HOST_FAILURES[r].blocksHost,
);

export const HOST_FAILURE_FORBIDDEN_WORDS = /\b(crash(ed|es)?|daemon|wake|bind|roster)\b/i;

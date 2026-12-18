// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { HostConfigKey } from "../../core/host-config.js";
export type ConfigFormat = "json" | "jsonc" | "toml-block";
export type Level = "verified-local" | "from-docs" | "unknown";

export interface ConfigTarget {
  host: HostConfigKey;
  format: ConfigFormat;
  key: string[];
  stdio?: (c: {
    command: string;
    args: string[];
    env: Record<string, string>;
  }) => Record<string, unknown>;
  remote?: (c: { url: string; token: string }) => Record<string, unknown>;
  requireDir?: boolean;
  restart: boolean;
}

export interface NudgeHints {
  external: Array<{ id: string; level: Level; note: string }>;
  scheduler?: { level: Level; minMinutes?: number; note: string };
  mcpNotifications?: string;
}

export interface AppPreset {
  id: string;
  title: string;
  detect: { apps?: string[]; bins?: string[] };
  config?: ConfigTarget;
  steps: string[];
  unavailable?: boolean;
  afterWrite?: string[];
  tier: "pull" | "headless-via-adapter" | "acp-client";
  adapter?: string;
  verification: Level;
  nudge: NudgeHints;
  webOnly?: boolean;
}

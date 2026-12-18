// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type ConfigRead =
  { state: "absent" } | { state: "unreadable" } | { state: "ok"; json: unknown };
export interface HomeSnapshot {
  home: string;
  files: Record<string, unknown>;
  appSupport: Record<string, unknown>;
  entries: Record<string, string | null>;
  projects: Record<string, { state: "ok"; keys: string[] } | { state: "absent" | "unreadable" }>;
  registrations: Record<string, string>;
  logins?: string[];
  accounts?: string[];
  runRoots?: string[];
  runMentions?: Record<string, number>;
}
export const SCRATCH_PROJECT: RegExp;
export function claudeConfigFiles(home: string, configDirs?: string[]): string[];
export function readConfig(file: string): ConfigRead;
export const TEST_TEXT: RegExp;
export function registrationChanges(
  file: string,
  x: string,
  y: string,
): Array<{ name: string; before: string; after: string }>;
export function realHome(): string;
export function snapshot(
  home?: string,
  configDirs?: string[],
  appFiles?: string[],
  o?: { runRoot?: string; appServers?: () => Record<string, string> },
): HomeSnapshot;
export function diff(a: HomeSnapshot, b: HomeSnapshot): { changed: string[]; note: string[] };

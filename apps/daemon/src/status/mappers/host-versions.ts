// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  HostRulesStore,
  VERSION_FORMAT,
  versionVerdict,
  type HostRules,
} from "../../session-bind/host-rules.js";
import { baobooHome } from "../../core/paths.js";

export type HostKey = "claude-code" | "agy" | "codex" | "acp" | "spec";
export type VersionRule = "stream" | "json";
export { VERSION_FORMAT };

let rulesHome: string | undefined;
export function useHostRulesHome(home: string | undefined): void {
  rulesHome = home;
}
export function mapperRulesInForce(now: Date = new Date()): HostRules {
  return rulesInForceAt(rulesHome ?? baobooHome(), now);
}
export function rulesInForceAt(home: string, now: Date = new Date()): HostRules {
  try {
    return new HostRulesStore(home).current(now);
  } catch {
    return {
      serial: 0,
      hosts: { "claude-code": { registry: [], transcript: [], stream: [] } },
    };
  }
}

export function isMeasuredVersion(
  host: HostKey,
  rule: VersionRule,
  version: unknown,
  rules?: HostRules,
): boolean {
  if (host !== "claude-code" || rule !== "stream") return false;
  return versionVerdict(rules ?? mapperRulesInForce(), "stream", version) !== "unchecked";
}

export function exactVersion(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const t = text.trim();
  return VERSION_FORMAT.test(t) ? t : undefined;
}

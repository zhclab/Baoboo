// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { isReleaseBuild, officialServerOnly } from "./core/buildflags.js";
import { LEGACY_OWNER_RUNS_UNTIL_PL10 } from "./adapters/policy.js";
import { TEAM_FOR_RELEASE } from "./team/release-switch.js";
import { ASK_FOR_FRIENDS, CODEX_ASK_FOR_FRIENDS, SANDBOX_FOR_FRIENDS } from "./tasks/admission.js";
import { HERMES_LEVELS_FOR_FRIENDS } from "./tasks/hermes-task.js";
import { BUILTIN_HOST_RULES } from "./session-bind/host-rules.js";
import { versionInfo } from "./version.js";
import { DATA_SCHEMA_VERSION } from "./core/migrate/data-version.js";
import { CODRIVE_IN_RELEASE, SANDBOX_IN_RELEASE } from "@baoboo/protocol";

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

export const hostRulesId = (rules: unknown): string =>
  `sha256:${crypto.createHash("sha256").update(canonicalJson(rules)).digest("hex")}`;

export function versionReport() {
  const v = versionInfo();
  return {
    version: v.version,
    commit: v.commit,
    tree: v.tree,
    release_build: isReleaseBuild(),
    official_server_only: officialServerOnly(),
    data_schema_version: DATA_SCHEMA_VERSION,
    switches: {
      ASK_FOR_FRIENDS,
      LEGACY_OWNER_RUNS_UNTIL_PL10,
      TEAM_FOR_RELEASE,
      CODEX_ASK_FOR_FRIENDS,
      SANDBOX_FOR_FRIENDS,
      HERMES_LEVELS_FOR_FRIENDS,
      SANDBOX_IN_RELEASE,
      CODRIVE_IN_RELEASE,
    },
    measured_versions: { id: hostRulesId(BUILTIN_HOST_RULES), serial: BUILTIN_HOST_RULES.serial },
  };
}

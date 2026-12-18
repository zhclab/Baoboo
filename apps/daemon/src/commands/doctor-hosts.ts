// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { HOST_FAILURES, formatBaobooId } from "@baoboo/protocol";
import type { HostHealthEntry } from "../status/host-health.js";
import { BLOCK_MS, type headlessReadiness } from "../status/host-health.js";
import { cliFor, type AgentConfig } from "../core/config.js";
import { knownLocations } from "../adapters/host-locations.js";
import { APPS } from "../adapters/apps/index.js";
import {
  BACKUP_KEEP,
  listBackupsChecked,
  removeSurplusBackups,
  surplusBackups,
} from "../adapters/connect.js";

export interface HostCheck {
  id: string;
  level: "ok" | "warn" | "problem";
  title: string;
  detail?: string;
  fix?: string;
}

const HOST_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
};

export function hostName(key: string): string {
  const [base, lane] = key.split(":");
  const n = HOST_NAMES[base ?? ""] ?? base ?? key;
  return lane === "live" ? `${n} (shared conversation)` : n;
}

function ago(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ago`;
}

export function hostFailureChecks(
  handle: string,
  entries: ReadonlyArray<HostHealthEntry & { blocking?: boolean }>,
  now = Date.now(),
): HostCheck[] {
  return entries.map((e) => {
    const info = HOST_FAILURES[e.reason];
    const said = e.line ? `Its app said: "${e.line}"` : undefined;
    const held =
      e.blocking === true
        ? `New messages to it are not started until you fix this (at most ${Math.round(BLOCK_MS / 60_000)} minutes after the failure, then one is tried again).`
        : undefined;
    return {
      id: `host_failure_${e.host}`,
      level: info.heals ? "warn" : "problem",
      title: `Your AI ${formatBaobooId(handle)}: ${info.full} (${hostName(e.host)}, ${ago(now - e.at)})`,
      ...(said || held ? { detail: [said, held].filter(Boolean).join(" ") } : {}),
      fix: info.ownerFix,
    };
  });
}

export function codexModelCheck(
  configToml: string | undefined,
  modelsCacheJson: string | undefined,
): HostCheck | undefined {
  if (!configToml || !modelsCacheJson) return undefined;
  const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(configToml);
  if (!m) return undefined;
  const model = m[1]!;
  let slugs: string[];
  try {
    const j = JSON.parse(modelsCacheJson) as { models?: Array<{ slug?: unknown }> };
    if (!Array.isArray(j.models) || j.models.length === 0) return undefined;
    slugs = j.models.map((x) => x.slug).filter((s): s is string => typeof s === "string");
  } catch {
    return undefined;
  }
  if (slugs.length === 0 || slugs.includes(model)) return undefined;
  return {
    id: "codex_model",
    level: "warn",
    title: `Codex is set to the model "${model}", which this Codex account does not list`,
    detail: `Codex conversations you share may fail with "model is not supported". Models it lists: ${slugs.slice(0, 6).join(", ")}${slugs.length > 6 ? ", ..." : ""}.`,
    fix: `Choose a listed model in Codex (or change "model" in your Codex config.toml)`,
  };
}

export function backedUpFiles(
  userHome: string,
  o: { baobooHome?: string; env?: NodeJS.ProcessEnv } = {},
): string[] {
  const out = new Set<string>();
  for (const a of APPS)
    if (a.config)
      for (const l of knownLocations(a.config.host, {
        baobooHome: o.baobooHome,
        env: o.env,
        home: userHome,
      }))
        out.add(l.file);
  return [...out];
}

const mb = (n: number): string =>
  n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

export function backupChecks(files: readonly string[]): HostCheck[] {
  const out: HostCheck[] = [];
  for (const f of files) {
    const s = surplusBackups(f);
    if (s.files.length === 0) continue;
    const shown = f;
    out.push({
      id: `backups_${shown}`,
      level: "warn",
      title: `${s.files.length} old Baoboo backups of ${shown} (${mb(s.bytes)})`,
      detail: `Baoboo keeps the oldest backup (the earliest copy of this file) and the newest ${BACKUP_KEEP}. These ${s.files.length} are the versions in between; they are removed only if you ask.`,
      fix: "baoboo doctor --clean-backups",
    });
  }
  return out;
}

export function cleanBackups(files: readonly string[], out: (l: string) => void): number {
  let removed = 0;
  let bytes = 0;
  let failed = 0;
  let unreadable = 0;
  const told = new Set<string>();
  for (const f of files) {
    const dir = path.dirname(f);
    const listing = listBackupsChecked(f);
    if (!listing.readable) {
      unreadable++;
      if (told.has(dir)) continue;
      told.add(dir);
      out(
        `Baoboo couldn't check ${dir} for old backups. Check that you can open it. Then run:\n  baoboo doctor --clean-backups`,
      );
      continue;
    }
    const r = removeSurplusBackups(f, listing.names);
    removed += r.removed;
    bytes += r.bytes;
    failed += r.failed;
  }
  if (failed > 0)
    out(
      "Baoboo couldn't remove some old backups. Check that you can write to their folders, then run:\n  baoboo doctor --clean-backups",
    );
  out(
    removed === 0
      ? unreadable > 0 || failed > 0
        ? "No old Baoboo backups were removed."
        : "No old Baoboo backups to remove."
      : `Removed ${removed} old Baoboo backups (${mb(bytes)}); the oldest and the newest ${BACKUP_KEEP} of each file are kept.`,
  );
  return removed;
}

export function backgroundHostKey(agent: Pick<AgentConfig, "cli" | "driver">): string {
  if (agent.cli && agent.cli !== "claude" && agent.cli !== "codex") return agent.cli;
  return cliFor(agent) === "codex" ? "codex" : "claude-code";
}

export function readinessCheck(
  handle: string,
  r: ReturnType<typeof headlessReadiness> | undefined,
): HostCheck | undefined {
  if (!r || r.headless === "ok" || !r.headless_reason) return undefined;
  const info = HOST_FAILURES[r.headless_reason];
  return {
    id: `readiness_${handle}`,
    level: "problem",
    title: `Your AI ${formatBaobooId(handle)} can't take new messages in the background right now: ${info.full}`,
    fix: info.ownerFix,
  };
}

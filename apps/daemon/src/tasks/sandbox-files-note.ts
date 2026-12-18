// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { TASK_LIMITS } from "@baoboo/protocol";
import type { ExportEntry } from "./sandbox-export.js";

const MIB = 1024 * 1024;
const NAMES_SHOWN = 5;

function why(reason: string | undefined): string {
  switch (reason) {
    case "too_many_files":
      return `more than ${TASK_LIMITS.export_files_max} files`;
    case "too_large":
      return `over ${Math.round(TASK_LIMITS.export_file_max_bytes / MIB)} MiB`;
    case "task_limit":
      return `over ${Math.round(TASK_LIMITS.export_task_max_bytes / MIB)} MiB in all`;
    case "cannot_open":
    case "changed_while_read":
      return "could not be read";
    default:
      return "not a plain file";
  }
}

export interface FileTrouble {
  name: string;
  why: string;
}

export function fileTroubles(entries: ExportEntry[], failed: string[]): FileTrouble[] {
  const out: FileTrouble[] = [];
  for (const e of entries) {
    if (e.state !== "skipped") continue;
    out.push({ name: e.name ?? e.rel, why: why(e.reason) });
  }
  for (const name of failed) out.push({ name, why: "could not be sent" });
  return out;
}

export function skippedLine(
  troubles: FileTrouble[],
  hide: (name: string) => boolean = () => false,
): string {
  if (troubles.length === 0) return "";
  const shown = troubles
    .slice(0, NAMES_SHOWN)
    .map((t) => `${hide(t.name) ? "a file" : t.name} (${t.why})`);
  const more = troubles.length - shown.length;
  const list = shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
  const retry = troubles.some((t) => t.why === "could not be sent");
  return `Not sent: ${list}. ${retry ? "Ask again and I will try once more." : "Ask the AI for fewer or smaller files."}`;
}

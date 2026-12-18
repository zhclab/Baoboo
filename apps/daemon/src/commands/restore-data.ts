// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { restoreData, type SchemaDeps } from "../core/migrate/data-schema.js";

export const HELP = [
  "usage: baoboo restore-data <release>   (the release you had before, as baoboo --version showed it then)",
  "Returns this computer's Baoboo data to what an earlier release reads, from the backup made when it was updated, so that release can be installed again. To stop Baoboo first, run:\n  baoboo run --stop\nWho can use your AIs stays as it is today. If the restore can't start, nothing is changed. If a restore is interrupted, run the same command to try to resume it. If Baoboo reports a missing or damaged restore file, run:\n  baoboo doctor",
] as const;

export async function restoreDataCommand(o: {
  home: string;
  argv: readonly string[];
  out?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  deps?: SchemaDeps;
}): Promise<number> {
  const out = o.out ?? ((l: string) => process.stdout.write(l + "\n"));
  if (o.argv.some((a) => a === "--help" || a === "-h")) {
    for (const l of HELP) out(l);
    return 0;
  }
  const option = o.argv.find((a) => a.startsWith("-"));
  if (option !== undefined) {
    out(
      `Unknown option ${option.replace(/[^0-9A-Za-z-]/g, "").slice(0, 40)}. Nothing was changed.`,
    );
    out(HELP[0]!);
    return 1;
  }
  const version = o.argv.length === 1 ? o.argv[0] : undefined;
  const r = await restoreData({
    home: o.home,
    version,
    ...(o.env ? { env: o.env } : {}),
    ...(o.deps ? { deps: o.deps } : {}),
  });
  for (const l of r.lines) out(l);
  return r.code;
}

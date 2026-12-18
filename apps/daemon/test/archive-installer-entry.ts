// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export function archiveInstallerEntry(script: string): string {
  const report = script.indexOf("report_update() {");
  const reportEnd = script.indexOf("\ndie() {", report);
  const entry = script.indexOf(
    'BIN_DIR="$PREFIX/bin"; ENTRY="$LIVE/bin/baoboo.mjs"; LEGACY=no; MIG_RC=0',
  );
  if (report < 0 || reportEnd < 0 || entry < 0)
    throw new Error("Archive installer fixture entry was not found");
  return script.slice(report, reportEnd) + "\n" + script.slice(entry);
}

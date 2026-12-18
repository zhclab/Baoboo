// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
console.error(
  "This script no longer builds a release. Use the release build (build.mjs in the release tools) from a clean checkout, with\n" +
    '  --identity "Developer ID Application: <Name> (<TEAMID>)" --notary-profile <profile>\n' +
    "Its runbook lists the steps and keys. A local test build: pnpm build:app",
);
process.exit(2);

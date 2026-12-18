// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
const SCHEMA_MAP =
  /^export const RELEASED_DATA_SCHEMAS: readonly \{ release: string; version: number \}\[\] = \[(?:\s*\{\s*release:\s*"[^"\n]+"\s*,\s*version:\s*\d+\s*\}\s*,?)+\s*\];$/m;

const MAP_FILES = new Set([
  "src/core/migrate/data-version.ts",
  "apps/daemon/src/core/migrate/data-version.ts",
]);

export function withoutSchemaMap(rel: string, text: string): string {
  return MAP_FILES.has(rel.replace(/\\/g, "/")) ? text.replace(SCHEMA_MAP, "") : text;
}

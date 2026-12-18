// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export interface BoundaryConfig {
  files: string[];
  strings: string[];
  importers: string[];
  capabilities?: Array<{ array: string; never: string[] }>;
}
export function loadConfig(root?: string): BoundaryConfig;
export function strayImporters(root: string, srcDir: string, cfg: BoundaryConfig): string[];
export function bundleFindings(text: string, inputs: string[], cfg: BoundaryConfig): string[];
export function builtFindings(files: string[], cfg?: BoundaryConfig): string[];
export function buildCli(o?: { stubs?: boolean }): Promise<{
  outputFiles: Array<{ text: string }>;
  metafile: { inputs: Record<string, unknown> };
}>;
export const base: (f: string) => string;

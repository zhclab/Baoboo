// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export function scopeFor(cwd: string): { root: string; own: string; skip: string[] };
export default function setup(project?: { config?: { root?: string } }): (() => void) | undefined;

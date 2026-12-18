// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export function rustCodeOnly(src: string): string {
  return src.replace(/^#\[cfg\(test\)\]\nmod \w+ \{\n[\s\S]*?^\}\n/gm, "");
}

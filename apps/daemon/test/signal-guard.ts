// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export function refusesSignal(
  pid: unknown,
  signal: unknown,
  ownGroup: number | undefined,
): boolean {
  if (signal === 0) return false;
  let target: number;
  try {
    target = (pid as number) | 0;
    if (pid != target) return false;
  } catch {
    return false;
  }
  if (target === 0 || target === -1) return true;
  return ownGroup !== undefined && ownGroup > 1 && target === -ownGroup;
}

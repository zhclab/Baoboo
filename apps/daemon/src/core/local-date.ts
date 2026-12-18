// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export function localDate(iso: string): string {
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return iso.slice(0, 10);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

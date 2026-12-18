// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const NEXT = "Busy with an earlier message. You're next.";
const PLACE = /^Busy with earlier messages\. You are number ([1-9]\d{0,3}) in line\.$/;

export const waitingPlaceLine = (place: number): string =>
  place <= 1 ? NEXT : `Busy with earlier messages. You are number ${place} in line.`;

export function parseWaitingPlace(detail: string | null | undefined): number | undefined {
  if (detail === NEXT) return 1;
  const m = detail ? PLACE.exec(detail) : null;
  return m && Number(m[1]) > 1 ? Number(m[1]) : undefined;
}

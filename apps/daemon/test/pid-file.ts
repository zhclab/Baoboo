// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";

export function pidFromFile(file: string): number {
  const text = fs.readFileSync(file, "utf8");
  const pid = Number(text.trim());
  if (!/^\s*\d+\s*$/.test(text) || !Number.isSafeInteger(pid) || pid <= 1)
    throw new Error(`${file} does not hold a process id: ${JSON.stringify(text)}`);
  return pid;
}

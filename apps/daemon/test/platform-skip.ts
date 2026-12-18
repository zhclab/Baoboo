// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const told = new Set<string>();
function say(skip: boolean, line: string): boolean {
  if (skip && !told.has(line)) {
    told.add(line);
    process.stderr.write(`[skipped on ${process.platform}] ${line}\n`);
  }
  return skip;
}

export function onlyOn(platforms: readonly NodeJS.Platform[], what: string): boolean {
  return say(
    !platforms.includes(process.platform),
    `${what}: runs only on ${platforms.join(", ")}`,
  );
}

export function notOn(platforms: readonly NodeJS.Platform[], what: string): boolean {
  return say(
    platforms.includes(process.platform),
    `${what}: does not run on ${platforms.join(", ")}`,
  );
}

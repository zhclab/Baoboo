// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import { afterAll, expect } from "vitest";
import { refusesSignal } from "./signal-guard.js";

let ownGroup: number | undefined;
try {
  ownGroup = Number(
    execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim(),
  );
} catch {
  ownGroup = undefined;
}
const refused: string[] = [];
const kill = process.kill.bind(process);
process.kill = (pid: number, signal?: string | number): true => {
  if (refusesSignal(pid, signal, ownGroup)) {
    const what = `process.kill(${pid}, ${JSON.stringify(signal ?? "SIGTERM")}) from ${new Error().stack?.split("\n")[2]?.trim() ?? "?"}`;
    refused.push(what);
    throw new Error(
      `signal guard: refused ${what}: it would signal this test run's whole process group`,
    );
  }
  return kill(pid, signal);
};

afterAll(() => {
  expect(refused, "signal guard: a test tried to signal its own process group").toEqual([]);
});

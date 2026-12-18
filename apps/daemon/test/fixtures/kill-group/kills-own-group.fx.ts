// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const group = Number(
  execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim(),
);
const values: unknown[] = [0, "", "0", " ", false, [], -1, -group, String(-group)];
for (const v of values)
  it(`process.kill(${JSON.stringify(v)}, "SIGTERM") is refused`, () => {
    expect(() => process.kill(v as number, "SIGTERM")).toThrow(/signal guard: refused/);
  });
it("an existence check (signal 0) is not refused", () => {
  expect(process.kill(process.pid, 0)).toBe(true);
});

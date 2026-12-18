// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUntil } from "../src/commands/access.js";

const realTZ = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
  if (realTZ === undefined) delete process.env.TZ;
  else process.env.TZ = realTZ;
});
const at = (tz: string, d: string) => {
  process.env.TZ = tz;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
  const iso = parseUntil(d) as string;
  const t = new Date(iso);
  return {
    iso,
    local: `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")} ${t.getHours()}:${t.getMinutes()}:${t.getSeconds()}`,
  };
};

describe("parseUntil on the computer's own clock", () => {
  it("Tokyo: end of 2026-12-31 local is 14:59:59 UTC", () => {
    const r = at("Asia/Tokyo", "2026-12-31");
    expect(r.iso).toBe("2026-12-31T14:59:59.000Z");
    expect(r.local).toBe("2026-12-31 23:59:59");
  });
  it("Los Angeles: end of 2026-12-31 local is 07:59:59 UTC on 1 January", () => {
    const r = at("America/Los_Angeles", "2026-12-31");
    expect(r.iso).toBe("2027-01-01T07:59:59.000Z");
    expect(r.local).toBe("2026-12-31 23:59:59");
  });
  it("a daylight-saving change day still ends at 23:59:59 local", () => {
    expect(at("America/Los_Angeles", "2026-11-01").local).toBe("2026-11-01 23:59:59");
    expect(at("Europe/London", "2026-10-25").local).toBe("2026-10-25 23:59:59");
  });
  it("a day that does not exist is refused", () => {
    process.env.TZ = "Asia/Tokyo";
    expect(() => parseUntil("2026-02-30")).toThrow(/not a real date/);
  });
});

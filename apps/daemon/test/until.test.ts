// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { parseUntil } from "../src/commands/access.js";
import { cardText, describeApproval, localDate } from "../src/session-bind/grants-content.js";

const ZONES = ["UTC", "Asia/Shanghai", "America/Los_Angeles", "Pacific/Auckland"];
const saved = process.env.TZ;
afterAll(() => {
  if (saved === undefined) delete process.env.TZ;
  else process.env.TZ = saved;
});

const T0 = "2026-11-13T12:00:00.000Z";
const AI = uuidv7(),
  DEV = uuidv7(),
  OWNER = uuidv7();
const cardFor = (expires_at: string): string => {
  const doc = {
    v: 1,
    ai_id: AI,
    device_id: DEV,
    owner_id: OWNER,
    epoch: 1,
    share_epoch: 1,
    folded_rev_seq: 0,
    issued_at: T0,
    source: { host: "claude-code", native_session_id: "s1", project_dir: "/p" },
    approvers: [],
    grants: [
      {
        grant_id: uuidv7(),
        rev: 1,
        grantee: uuidv7(),
        grantee_baoboo_id: "23456789",
        grantee_name: "Bob",
        project_dir: "/p",
        level: "ask",
        tool_network: false,
        budget: "standard",
        issued_at: T0,
        issued_epoch: 1,
        expires_at,
      },
    ],
  };
  const r = describeApproval(null, doc as never, {});
  return JSON.stringify(r.ok ? cardText(r.card) : r);
};

describe.each(ZONES)("--until in %s", (zone) => {
  beforeAll(() => {
    process.env.TZ = zone;
  });
  it("ends at 23:59:59 local, and the card and the listing show the typed day", () => {
    const iso = parseUntil("2099-12-31") as string;
    const t = new Date(iso);
    expect([t.getHours(), t.getMinutes(), t.getSeconds()]).toEqual([23, 59, 59]);
    expect(localDate(t)).toBe("2099-12-31");
    expect(cardFor(iso)).toContain("Until 2099-12-31");
  });
  it("still refuses a date that is not real, or is past", () => {
    expect(() => parseUntil("2099-02-31")).toThrow(/not a real date/);
    expect(() => parseUntil("2001-01-01")).toThrow(/future/);
    expect(parseUntil("never")).toBeNull();
  });
});

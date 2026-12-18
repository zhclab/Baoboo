// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { readJournal } from "../src/core/migrate/journal.js";
import { migrationNotice } from "../src/core/migrate/notice.js";
import {
  noteTermsNotice,
  pendingTermsEnd,
  termsNoticeSentence,
  termsStatusLine,
} from "../src/core/terms-notice.js";

const UNTIL = "2026-12-26T23:59:59.999Z";
const DAY = 86_400_000;
const dirs: string[] = [];
function make() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "terms-notice-"));
  dirs.push(home);
  return { home, store: new Store(path.join(home, "s.db")) };
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const reviews = (home: string) => {
  const j = readJournal(home);
  return j.kind === "ok" ? j.record.review.filter((e) => e.kind === "terms_notice") : [];
};

describe("terms notice on the owner's computer", () => {
  it.each([
    ["Asia/Tokyo", "Dec 27, 2026, 08:59"],
    ["Australia/Sydney", "Dec 27, 2026, 10:59"],
    ["America/Los_Angeles", "Dec 26, 2026, 15:59"],
  ])("%s: the line names the day and local time of the real end", (zone, text) => {
    expect(termsNoticeSentence(UNTIL, zone)).toBe(
      `New Terms: open heybaoboo.com and accept them by ${text}, or your AIs stop answering.`,
    );
  });

  it("the status line shows while the end is ahead, and goes when the server stops naming it", () => {
    const { home, store } = make();
    const now = new Date("2026-12-14T00:00:00Z");
    expect(termsStatusLine(store, now, "UTC")).toBeUndefined();
    noteTermsNotice({ store, home, now }, UNTIL);
    expect(termsStatusLine(store, now, "UTC")).toContain("accept them by Dec 26, 2026, 23:59");
    expect(pendingTermsEnd(store, new Date(UNTIL))).toBeUndefined();
    noteTermsNotice({ store, home, now }, undefined);
    expect(termsStatusLine(store, now, "UTC")).toBeUndefined();
  });

  it("the Mac app list gets one entry on the first day and one more in the last 3 days, never twice", () => {
    const { home, store } = make();
    const first = new Date("2026-12-13T08:00:00Z");
    noteTermsNotice({ store, home, now: first }, UNTIL);
    noteTermsNotice({ store, home, now: new Date(first.getTime() + 3600_000) }, UNTIL);
    expect(reviews(home)).toHaveLength(1);
    const late = new Date(Date.parse(UNTIL) - 2 * DAY);
    noteTermsNotice({ store, home, now: late }, UNTIL);
    noteTermsNotice({ store, home, now: new Date(late.getTime() + 3600_000) }, UNTIL);
    expect(reviews(home)).toHaveLength(2);
    const note = migrationNotice(home, "0.3.0");
    expect(note?.changed.filter((l) => l.startsWith("New Terms: open heybaoboo.com"))).toHaveLength(
      2,
    );
  });

  it("a computer that first hears in the last 3 days gets one entry", () => {
    const { home, store } = make();
    noteTermsNotice({ store, home, now: new Date(Date.parse(UNTIL) - DAY) }, UNTIL);
    expect(reviews(home)).toHaveLength(1);
  });

  it("an accepted owner or an ended period adds nothing", () => {
    const { home, store } = make();
    noteTermsNotice({ store, home, now: new Date("2026-12-14T00:00:00Z") }, undefined);
    noteTermsNotice({ store, home, now: new Date("2026-12-28T00:00:00Z") }, UNTIL);
    expect(reviews(home)).toHaveLength(0);
  });

  it("a damaged journal is left alone", () => {
    const { home, store } = make();
    fs.mkdirSync(path.join(home, "migration"), { recursive: true });
    fs.writeFileSync(path.join(home, "migration", "journal.json"), "{not json");
    noteTermsNotice({ store, home, now: new Date("2026-12-14T00:00:00Z") }, UNTIL);
    expect(fs.readFileSync(path.join(home, "migration", "journal.json"), "utf8")).toBe("{not json");
  });
});

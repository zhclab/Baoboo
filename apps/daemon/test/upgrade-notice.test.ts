// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addReview,
  emptyJournal,
  reviewReadSeq,
  writeJournal,
} from "../src/core/migrate/journal.js";
import { newDataVersion, writeDataVersion } from "../src/core/migrate/data-version.js";
import { ackReview, migrationNotice } from "../src/core/migrate/notice.js";
import { versionInfo } from "../src/version.js";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});
const home = (): string => {
  const h = fs.mkdtempSync(path.join(process.env.BAOBOO_TEST_RUN_ROOT ?? os.tmpdir(), "n"));
  homes.push(h);
  fs.mkdirSync(path.join(h, "migration"), { recursive: true });
  return h;
};
const v = versionInfo().version;

describe("migrationNotice", () => {
  it("is null with no journal or a clean one", () => {
    const h = home();
    expect(migrationNotice(h, v)).toBeNull();
    writeJournal(h, emptyJournal());
    expect(migrationNotice(h, v)).toBeNull();
  });

  it("lists what the update changed, and Got it marks it read like `baoboo migrate --done`", async () => {
    const h = home();
    const j = emptyJournal();
    addReview(j, { kind: "tools", text: "Claude Code now starts Baoboo from the app." });
    writeJournal(h, j);
    expect(migrationNotice(h, v)).toEqual({
      version: v,
      changed: ["Claude Code now starts Baoboo from the app."],
      failed: [],
      seq: 1,
    });
    ackReview(h);
    expect(reviewReadSeq(h)).toBe(j.review_seq);
    expect(migrationNotice(h, v)).toBeNull();
    const j2 = emptyJournal();
    j2.review_seq = j.review_seq;
    addReview(j2, { kind: "x", text: "Another thing." });
    writeJournal(h, j2);
    expect(migrationNotice(h, v)?.changed).toEqual(["Another thing."]);
  });

  it("an entry added after the note was drawn is not marked read by its Got it", () => {
    const h = home();
    const j = emptyJournal();
    addReview(j, { kind: "x", text: "A" });
    writeJournal(h, j);
    const shown = migrationNotice(h, v);
    expect(shown?.changed).toEqual(["A"]);
    addReview(j, { kind: "x", text: "B" });
    writeJournal(h, j);
    ackReview(h, shown?.seq);
    expect(migrationNotice(h, v)?.changed).toEqual(["B"]);
    ackReview(h, 1);
    expect(reviewReadSeq(h)).toBe(1);
  });

  describe("a step that could not finish", () => {
    const failing = (h: string, failures: number): void => {
      const dv = newDataVersion({ from: "0.2.x", myVersion: v });
      dv.steps.tools = { state: failures ? "failed" : "done", failures };
      writeDataVersion(h, dv);
    };
    const journalWithFailure = (h: string, j = emptyJournal()) => {
      j.steps.tools = {
        status: "failed",
        at: new Date().toISOString(),
        attempts: 1,
        thing: "your tool entries",
      };
      addReview(j, {
        kind: "step_failed",
        step: "tools",
        text: "Could not finish your tool entries: boom",
      });
      writeJournal(h, j);
      return j;
    };

    it("is listed once, not as a changed line, and Got it clears it", () => {
      const h = home();
      failing(h, 3);
      journalWithFailure(h);
      const n = migrationNotice(h, v);
      expect(n).toMatchObject({ changed: [], failed: ["your tool entries"] });
      ackReview(h, n?.seq);
      expect(migrationNotice(h, v)).toBeNull();
    });

    it("fixed, then failing three starts again after Got it: shown again", () => {
      const h = home();
      failing(h, 3);
      const j = journalWithFailure(h);
      ackReview(h, migrationNotice(h, v)?.seq);
      failing(h, 0);
      expect(migrationNotice(h, v)).toBeNull();
      failing(h, 3);
      addReview(j, {
        kind: "step_failed",
        step: "tools",
        text: "Could not finish your tool entries: again",
      });
      writeJournal(h, j);
      expect(migrationNotice(h, v)?.failed).toEqual(["your tool entries"]);
    });

    it("an unread failure of a step that is fixed since is not shown", () => {
      const h = home();
      failing(h, 0);
      journalWithFailure(h);
      expect(migrationNotice(h, v)).toBeNull();
    });
  });

  it("a long line is cut", () => {
    const h = home();
    const j = emptyJournal();
    addReview(j, { kind: "x", text: "word ".repeat(100) });
    writeJournal(h, j);
    expect(migrationNotice(h, v)?.changed[0]?.length).toBeLessThanOrEqual(160);
  });
});

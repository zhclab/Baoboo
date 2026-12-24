// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { preAllowSetupTools, removePreAllowedTools } from "../src/commands/preallow.js";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { addReview, emptyJournal, readJournal, writeJournal } from "../src/core/migrate/journal.js";
import { setBeforeCommitForTest } from "../src/core/replace-file.js";
import { Store } from "../src/core/store.js";
import { noteTermsNotice } from "../src/core/terms-notice.js";

const CASES = 2_048;
const SEED = 0xb91;
const DAY = 86_400_000;

function seededRandom() {
  let state = SEED;
  return (limit: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

const scratch: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-b91-range2-"));
  scratch.push(dir);
  return dir;
}
afterEach(() => {
  setBeforeCommitForTest(undefined);
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function prepareUninstall(dir: string, value: string, invalidByte: number) {
  const home = path.join(dir, "data");
  const settings = path.join(dir, "claude", "settings.json");
  expect(preAllowSetupTools(home, settings)).toBe("added");
  const doc = JSON.parse(fs.readFileSync(settings, "utf8")) as Record<string, unknown>;
  const valid = JSON.stringify({ ...doc, model: `${value}@` });
  const invalid = Buffer.from(valid);
  invalid[invalid.indexOf(0x40)] = invalidByte;
  const agentDir = path.join(home, "agents", "d1");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "device.key"), "test key");
  fs.writeFileSync(path.join(agentDir, "store.db"), "test message cache");
  const out: string[] = [];
  const uninstall = () =>
    uninstallCommand({
      home,
      deleteKeys: true,
      yes: true,
      env: {},
      out: (line) => out.push(line),
      deps: {
        userHome: dir,
        isTty: false,
        service: async () => "none",
        appLoginItem: async () => "none",
        stopBackground: async () => "none",
        stopPid: () => false,
      },
    });
  return { home, settings, valid, invalid, out, uninstall };
}

it("reports raw 0xff in a quoted Claude setting and still deletes local keys and data", async () => {
  const { home, settings, invalid, out, uninstall } = prepareUninstall(tempDir(), "opus", 0xff);
  fs.writeFileSync(settings, invalid);
  expect(removePreAllowedTools(home)).toContain(
    `couldn't check or remove its rules in ${settings}`,
  );
  expect(fs.readFileSync(settings)).toEqual(invalid);
  expect(await uninstall()).toBe(3);
  expect(out.join("\n")).toContain(`couldn't check or remove its rules in ${settings}`);
  expect(fs.existsSync(home)).toBe(false);
  expect(fs.readFileSync(settings)).toEqual(invalid);
});

it("confirmed uninstall deletes keys and data regardless of the recorded settings rewrite outcome", async () => {
  const random = seededRandom();
  const dir = tempDir();
  const failures: number[] = [];
  for (let i = 0; i < CASES; i++) {
    const work = path.join(dir, String(i));
    const value = `model-${random(1_000_000)}`;
    const { home, settings, valid, invalid, out, uninstall } = prepareUninstall(
      work,
      value,
      0x80 + random(0x80),
    );
    const mode = random(5);
    const before = [
      invalid,
      Buffer.from(valid.slice(0, -1)),
      Buffer.from(valid),
      Buffer.from(valid),
    ][mode];
    if (before) fs.writeFileSync(settings, before);
    else fs.rmSync(settings);
    setBeforeCommitForTest(
      mode === 2
        ? (file) => {
            if (file === settings) throw new Error("test write refusal");
          }
        : undefined,
    );

    const code = await uninstall().catch(() => -1);
    const after = fs.existsSync(settings) ? fs.readFileSync(settings) : undefined;
    const expected =
      mode === 3 ? Buffer.from(JSON.stringify({ model: `${value}@` }, null, 2) + "\n") : before;
    const reported = out.join("\n").includes(`couldn't check or remove its rules in ${settings}`);
    const contentsMatch = expected ? after?.equals(expected) : after === undefined;
    if (
      code !== (mode < 3 ? 3 : 0) ||
      fs.existsSync(home) ||
      reported !== mode < 3 ||
      !contentsMatch
    )
      failures.push(i);
    fs.rmSync(work, { recursive: true, force: true });
  }
  expect(failures).toHaveLength(0);
}, 400_000);

function termsSteps(home: string) {
  const journal = readJournal(home);
  if (journal.kind !== "ok") throw new Error(`Expected a readable journal, got ${journal.kind}`);
  return journal.record.review
    .filter((entry) => entry.kind === "terms_notice")
    .map((entry) => entry.step);
}

it("recognizes first-2026-12-29 when the same deadline arrives as a timestamp on December 20", () => {
  const home = tempDir();
  const store = new Store(":memory:");
  try {
    const journal = emptyJournal();
    const now = new Date("2026-12-20T00:00:00.000Z");
    addReview(
      journal,
      { kind: "terms_notice", step: "first-2026-12-29", text: "Legacy notice" },
      now,
    );
    writeJournal(home, journal);
    noteTermsNotice({ home, store, now }, "2026-12-29T00:00:00.000Z");
    expect(termsSteps(home)).toEqual(["first-2026-12-29"]);
  } finally {
    store.close();
  }
});

it("records at most one notice per deadline and phase across legacy and timestamp keys", () => {
  const random = seededRandom();
  const home = tempDir();
  const store = new Store(":memory:");
  const failures: number[] = [];
  try {
    for (let i = 0; i < CASES; i++) {
      const midnight = Date.UTC(2026, 0, 1 + random(365));
      const time = random(DAY - 1);
      const deadline = midnight + time;
      const until = new Date(deadline).toISOString();
      const late = random(2) === 0;
      const now = new Date(deadline - 1 - random(3 * DAY) - (late ? 0 : 3 * DAY));
      const phase = late ? "last3" : "first";
      const canonical = `${phase}-${until}`;
      const legacy = `${phase}-${new Date(midnight).toISOString().slice(0, 10)}`;
      const other = `${phase}-${new Date(deadline + 1).toISOString()}`;
      const format = random(3);
      const existing = format === 0 ? [other] : [other, format === 1 ? legacy : canonical];
      const journal = emptyJournal();
      for (const step of existing)
        addReview(journal, { kind: "terms_notice", step, text: "Notice" }, now);
      writeJournal(home, journal);
      noteTermsNotice({ home, store, now }, until);
      noteTermsNotice({ home, store, now }, until);
      const expected = format === 0 ? [...existing, canonical] : existing;
      if (termsSteps(home).join("\n") !== expected.join("\n")) failures.push(i);
    }
  } finally {
    store.close();
  }
  expect(failures).toHaveLength(0);
}, 400_000);

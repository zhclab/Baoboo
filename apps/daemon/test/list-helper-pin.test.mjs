// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";
import {
  LIST_HELPER_PREBUILT,
  listHelperBundleFindings,
  readListHelperPin,
} from "../scripts/lib/list-helper-pin.mjs";

const digest = (data) => crypto.createHash("sha256").update(data).digest("hex");

const temporary = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function toyPins() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "list-helper-pin-test-"));
  temporary.push(dir);
  const inputs = {
    "main.swift": "toy source",
    "build.sh": "toy build",
    [LIST_HELPER_PREBUILT]: "toy payload",
  };
  fs.mkdirSync(path.join(dir, "prebuilt"));
  for (const [rel, bytes] of Object.entries(inputs))
    fs.writeFileSync(path.join(dir, rel), bytes, {
      mode: rel === LIST_HELPER_PREBUILT ? 0o755 : 0o600,
    });
  const manifest = path.join(dir, "prebuilt", "SOURCE.sha256");
  const sums = Object.entries(inputs)
    .map(([name, bytes]) => `${digest(bytes)}  ${name}\n`)
    .join("");
  fs.writeFileSync(manifest, sums);
  return { dir, manifest, sums, inputs, file: path.join(dir, LIST_HELPER_PREBUILT) };
}

test("reads the actual payload only when the complete, unique source pins match", () => {
  const f = toyPins();
  const got = readListHelperPin(f.dir);
  assert.equal(got.file, f.file);
  assert.equal(got.sha256, digest(f.inputs[LIST_HELPER_PREBUILT]));
  assert.equal(got.bytes.toString(), f.inputs[LIST_HELPER_PREBUILT]);
});

for (const rel of ["main.swift", "build.sh", LIST_HELPER_PREBUILT])
  test(`rejects changed ${rel} against the real manifest`, () => {
    const f = toyPins();
    fs.appendFileSync(path.join(f.dir, rel), " changed");
    assert.throws(() => readListHelperPin(f.dir), /hash mismatch/);
  });

test("rejects missing, duplicate, or extra pin records", () => {
  const f = toyPins();
  const [first, second] = f.sums.split("\n");
  for (const text of [
    `${first}\n${second}\n`,
    f.sums + first + "\n",
    f.sums + first.replace("main.swift", "other.swift") + "\n",
  ]) {
    fs.writeFileSync(f.manifest, text);
    assert.throws(() => readListHelperPin(f.dir), /list helper pin manifest/);
  }
});

test("does not accept a symlink as the packaged helper", () => {
  const f = toyPins();
  const sibling = path.join(f.dir, "payload");
  fs.renameSync(f.file, sibling);
  fs.symlinkSync(sibling, f.file);
  assert.throws(() => readListHelperPin(f.dir), /regular executable/);
});

test("artifact checker requires both the source pin and the shipping bundle pin", () => {
  const f = toyPins();
  const { sha256: pin } = readListHelperPin(f.dir);
  const args = { label: "test package", file: f.file, bundle: `const pin = "${pin}";`, pin };
  assert.deepEqual(listHelperBundleFindings(args), []);
  assert.match(listHelperBundleFindings({ ...args, bundle: "" })[0], /does not pin/);
  fs.appendFileSync(f.file, " changed");
  const different = digest(fs.readFileSync(f.file));
  assert.match(
    listHelperBundleFindings({ ...args, bundle: `const pin = "${different}";` })[0],
    /differs from the verified source pin/,
  );
  fs.chmodSync(f.file, 0o644);
  assert.match(listHelperBundleFindings(args)[0], /no regular executable/);
});

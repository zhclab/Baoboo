// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "install-macos.sh");
const text = fs.readFileSync(SCRIPT, "utf8");
const start = text.indexOf("drop_line() {");
const end = text.indexOf("\nadd_line()");
assert.ok(start > 0 && end > start);
const LINE = 'export PATH="$HOME/.local/bin:$PATH" # added by the Baoboo installer';

function run(dir, body) {
  const prog = `PATH_LINE='${LINE}'; FAIL=no; BAD=""; say() { printf '%s\\n' "$@"; }\n${text.slice(start, end)}\n${body}`;
  return execFileSync("/bin/bash", ["-c", prog], {
    cwd: dir,
    env: { PATH: "/usr/bin:/bin", HOME: dir },
    encoding: "utf8",
  });
}

test("the temp file is made by mktemp, not a fixed name", () => {
  assert.match(text.slice(start, end), /mktemp "\$1\.baoboo\.XXXXXX"/);
  assert.doesNotMatch(text.slice(start, end), /\.baoboo\.\$\$/);
});

test("a normal update keeps the other lines and leaves no temp file", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-f6-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-f6-bin-"));
  try {
    const f = path.join(d, ".zshrc");
    fs.writeFileSync(f, `alias a=b\n${LINE}\n`);
    let path0 = "";
    if (process.platform !== "darwin") {
      const stat = '#!/bin/sh\n[ "$1 $2" = "-f %Lp" ] || exit 1\nexec /usr/bin/stat -c %a "$3"\n';
      fs.writeFileSync(path.join(bin, "stat"), stat, { mode: 0o755 });
      path0 = `PATH="${bin}:$PATH"; `;
    }
    const out = run(d, `${path0}drop_line "${f}"; echo FAIL=$FAIL`);
    assert.match(out, /FAIL=no/);
    assert.equal(fs.readFileSync(f, "utf8"), "alias a=b\n");
    assert.deepEqual(fs.readdirSync(d), [".zshrc"]);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("a failed update (no temp file can be made) marks FAIL and leaves the file as it was", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-f6-"));
  try {
    const f = path.join(d, ".zshrc");
    fs.writeFileSync(f, `alias a=b\n${LINE}\n`);
    fs.chmodSync(d, 0o500);
    let out;
    try {
      out = run(d, `drop_line "${f}"; echo FAIL=$FAIL`);
    } finally {
      fs.chmodSync(d, 0o700);
    }
    if (process.getuid && process.getuid() === 0) return;
    assert.match(out, /FAIL=yes/);
    assert.match(out, /left as it is/);
    assert.equal(fs.readFileSync(f, "utf8"), `alias a=b\n${LINE}\n`);
  } finally {
    fs.chmodSync(d, 0o700);
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("the uninstall stops at fail_exit (record kept) when FAIL is set after the file loop", () => {
  const i = text.indexOf('do drop_line "$f"; done');
  const j = text.indexOf('[ "$FAIL" = no ] || fail_exit', i);
  assert.ok(i > 0 && j > i && j - i < 400);
});

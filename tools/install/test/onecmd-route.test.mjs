// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { URL } from "node:url";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

const src = fs.readFileSync(new URL("../install-macos.sh", import.meta.url), "utf8");
const pair = "PAIR-0123-4567-89AB-CDEF-GHJK-MNPQ-RS";
const one = "ONE-" + pair.slice(5);
const init = src.split("\n").find((line) => line.startsWith("unset PAIR_TOKEN;"));
const tokenRules = src.slice(src.indexOf('case "$PAIR_TOKEN" in'), src.indexOf("PROTO='=https'"));
const classify = (env) =>
  spawnSync(
    "/bin/bash",
    [
      "-c",
      [
        init,
        'tell() { printf "%s\\n" "$@"; }',
        "C='[0123456789ABCDEFGHJKMNPQRSTVWXYZ]'; G=\"$C$C$C$C\"",
        tokenRules,
        'printf "quiet=%s one=%s\\n" "$QUIET" "$ONE"',
      ].join("\n"),
    ],
    { env: { PATH: "/usr/bin:/bin", ...env }, encoding: "utf8" },
  );
const claude = { CLAUDE_CODE_SESSION_ID: "fixture-session" };

it("a Terminal line stays a Terminal line, whoever runs it", () => {
  for (const hints of [{}, claude, { ...claude, BAOBOO_AGENT: "1" }]) {
    const r = classify({ BAOBOO_PAIR_TOKEN: pair, ...hints });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("quiet=yes one=no\n");
    expect(r.stderr).toBe("");
  }
  expect(src).toContain('app_program setup --token-from-env <"$IN"');
});

it("the one line goes on when Claude runs it, in a terminal and in the Claude app", () => {
  for (const entry of ["cli", "claude-desktop", "sdk-cli"]) {
    const r = classify({ BAOBOO_PAIR_TOKEN: one, ...claude, CLAUDE_CODE_ENTRYPOINT: entry });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("quiet=yes one=yes\n");
  }
  expect(src).toContain("app_program setup --agent --token-from-env </dev/null");
});

it("the one line pasted into Terminal installs nothing and says where it belongs", () => {
  const r = classify({ BAOBOO_PAIR_TOKEN: one });
  expect(r.status).toBe(4);
  expect(r.stdout).toBe("");
  expect(r.stderr).toBe(
    "This line is for Claude, so nothing was installed. Paste all of it into Claude Code in Terminal and Claude does the rest. To do it yourself instead, click Return to setup on the Baoboo page, then Copy, and paste that line here.\n",
  );
});

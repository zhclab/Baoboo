// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { installCommand } from "./installer-command.mjs";

it("keeps the private bootstrap location at 0700 and the synthetic bundle directories at 0755", () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "d3-install-mode-"));
  try {
    const input = path.join(scratch, "input");
    mkdirSync(path.join(input, "Synthetic.app", "Contents"), { recursive: true, mode: 0o755 });
    chmodSync(path.join(input, "Synthetic.app"), 0o755);
    chmodSync(path.join(input, "Synthetic.app", "Contents"), 0o755);
    writeFileSync(path.join(input, "Synthetic.app", "Contents", "fixture.txt"), "synthetic only\n");
    const archive = path.join(scratch, "fixture.tar");
    const packed = spawnSync("/usr/bin/tar", ["-cf", archive, "-C", input, "Synthetic.app"], {
      encoding: "utf8",
    });
    expect(packed.status, packed.stderr).toBe(0);

    const command = installCommand();
    const boundary = command.indexOf(" && /usr/bin/curl ");
    expect(boundary).toBeGreaterThan(0);
    const setup = command.slice(0, boundary);
    expect(setup).toBe(
      '(d=$(umask 077; /usr/bin/mktemp -d "${TMPDIR:-/tmp}/baoboo-install.XXXXXX") || exit 1; trap \'/bin/rm -rf "$d"\' EXIT; cd "$d"',
    );
    const result = path.join(scratch, "observed.app");
    const extracted = spawnSync(
      "/bin/sh",
      [
        "-c",
        `umask 022; ${setup} && /bin/ls -ld . && /usr/bin/tar -xf "$1" && /bin/mv Synthetic.app "$2")`,
        "synthetic-bootstrap",
        archive,
        result,
      ],
      { env: { TMPDIR: scratch, PATH: "/usr/bin:/bin", LC_ALL: "C" }, encoding: "utf8" },
    );
    expect(extracted.status, extracted.stderr).toBe(0);
    expect(extracted.stdout).toMatch(/^drwx------/);
    expect(statSync(result).mode & 0o777).toBe(0o755);
    expect(statSync(path.join(result, "Contents")).mode & 0o777).toBe(0o755);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

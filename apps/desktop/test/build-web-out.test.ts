// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = path.resolve(import.meta.dirname, "..");
const run = (out: string) =>
  spawnSync(process.execPath, [path.join(dir, "scripts", "build-web.mjs")], {
    cwd: dir,
    env: { ...process.env, BAOBOO_WEB_OUT: out },
    encoding: "utf8",
  });

describe("build-web.mjs BAOBOO_WEB_OUT", () => {
  it.each([dir, path.resolve(dir, "../web"), path.resolve(dir, ".."), path.parse(dir).root])(
    "refuses %s before removing anything",
    (out) => {
      const r = run(out);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/BAOBOO_WEB_OUT must not be/);
    },
  );

  it("refuses a symlink that points at the app folder", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "webout-"));
    try {
      const link = path.join(d, "link");
      fs.symlinkSync(dir, link);
      const r = run(link);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/BAOBOO_WEB_OUT must not be/);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

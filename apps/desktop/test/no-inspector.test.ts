// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { notOn } from "../../daemon/test/platform-skip.js";

const guard = path.resolve(import.meta.dirname, "../sidecar/no-inspector.ts");
const poke =
  'process.kill(process.pid, "SIGUSR1"); setTimeout(() => { console.log("alive"); process.exit(0); }, 2500)';

function run(args: string[]): string {
  const r = spawnSync(process.execPath, ["--inspect-port=0", ...args, "-e", poke], {
    encoding: "utf8",
    timeout: 20_000,
  });
  return `${r.stdout}${r.stderr}`;
}

describe.skipIf(notOn(["win32"], "SIGUSR1 does not exist on Windows"))(
  "SIGUSR1 never opens the inspector",
  () => {
    it("a plain Node opens it (so the check below can fail)", () => {
      expect(run([])).toContain("Debugger listening");
    });
    it("with the sidecar's first import, nothing opens and the process keeps running", () => {
      const out = run(["--experimental-strip-types", "--no-warnings", "--import", guard]);
      expect(out).not.toContain("Debugger listening");
      expect(out).toContain("alive");
    });
  },
);

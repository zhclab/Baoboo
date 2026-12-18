// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../src/core/config.js";
import { INCONCLUSIVE, NO_REPLY } from "../src/commands/install-readiness.js";
import { versionInfo } from "../src/version.js";
import { setupCommand, type SetupDeps } from "../src/commands/setup.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function scratch(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-b91-svc-"));
  dirs.push(d);
  return d;
}
function deps(h: string, over: Partial<SetupDeps>): SetupDeps {
  return {
    pair: async (o) => {
      new ConfigStore(h).upsertAgent(
        {
          handle: "11112222",
          actor_id: "01a",
          device_id: "d1",
          driver: "claude-code",
          wake: ["channel", "headless"],
          file_roots: [],
        },
        "https://api.heybaoboo.com",
      );
      o.onCode({ code: "ABCD-EFGH" });
    },
    openUrl: () => undefined,
    connect: () => ({ changed: true }),
    hostsFound: () => ["claude-code"],
    service: async () => ({ code: 0, changed: true }),
    confirmFriends: async () => "none",
    nodeVersion: "22.1.0",
    platform: "darwin",
    ...over,
  };
}
async function run(over: Partial<SetupDeps>) {
  const h = scratch();
  const out: string[] = [];
  await setupCommand({ home: h, deps: deps(h, over), env: {}, out: (l) => out.push(l) });
  return out;
}

describe("setup when the background job did not start", () => {
  it("says what failed and the one command to run next, and never ends with Done", async () => {
    const out = await run({
      service: async () => ({ code: 1, changed: false }),
      ready: async () => NO_REPLY,
    });
    const text = out.join("\n");
    expect(text).not.toMatch(/(^|\n)Done\./);
    expect(text.match(/^ {2}baoboo .+$/gm)).toEqual(["  baoboo service install"]);
    expect(out.at(-1)).toBe(
      "Baoboo couldn't load its background job. Next, run:\n  baoboo service install",
    );
  });

  it("an inconclusive readiness check keeps one read-only command and no Done", async () => {
    const out = await run({
      service: async () => ({ code: 1, changed: false }),
      ready: async () => INCONCLUSIVE,
    });
    const text = out.join("\n");
    const next = `  baoboo status --ready --expect ${versionInfo().version}`;
    expect(text).not.toMatch(/(^|\n)Done\.|not running|didn't start/);
    expect(text.match(/^ {2}baoboo .+$/gm)).toEqual([next]);
    expect(out.at(-1)).toContain("couldn't verify whether the background program is ready");
    expect(out.at(-1)).toContain(next);
  });

  it("control: when the job starts it still ends with Done", async () => {
    const out = await run({
      ready: async () => ({ code: 0, reason: "ready", version: versionInfo().version }),
    });
    expect(out.at(-1)).toMatch(/^Done\./);
  });
});

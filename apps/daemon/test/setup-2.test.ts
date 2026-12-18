// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_INSTALL_FOLDERS } from "../src/commands/claude-bin.js";
import { ConfigStore } from "../src/core/config.js";
import { CLAUDE_NOT_FOUND, setupCommand, type SetupDeps } from "../src/commands/setup.js";

const dirs: string[] = [];
const usual = [...CLAUDE_INSTALL_FOLDERS];
beforeEach(() => {
  CLAUDE_INSTALL_FOLDERS.length = 0;
});
afterEach(() => {
  CLAUDE_INSTALL_FOLDERS.push(...usual.filter((f) => !CLAUDE_INSTALL_FOLDERS.includes(f)));
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});
const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
async function run(over: Partial<SetupDeps>) {
  const h = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-setup-")), "h");
  dirs.push(path.dirname(h));
  fs.mkdirSync(h);
  const deps: SetupDeps = {
    pair: async (o) => {
      new ConfigStore(h).upsertAgent(AGENT, "https://api.heybaoboo.com");
      o.onCode({ code: "ABCD-EFGH" });
    },
    openUrl: () => undefined,
    connect: () => ({ changed: true }),
    hostsFound: () => ["claude-code"],
    service: async () => ({ code: 0, changed: true }),
    confirmFriends: async () => "none",
    nodeVersion: "22.1.0",
    platform: "darwin",
    openClaudeSessions: () => [],
    ...over,
  };
  const out: string[] = [];
  const code = await setupCommand({ home: h, deps, env: {}, out: (l) => out.push(l) });
  return { code, out, text: out.join("\n") };
}

describe("setup checks that Claude Code really runs", () => {
  it("only the Claude app (no terminal program): says so with the next step, and never 'Done.' or the share sentence", async () => {
    const r = await run({ claudeRuns: async () => false });
    expect(r.code).toBe(0);
    const says =
      /Baoboo couldn't start Claude Code\. If you want this AI to answer through Claude Code, check which Claude Code program Baoboo can find\. Run:\n {2}baoboo [a-z ]+\nOnce Claude Code starts, run this command to finish setup:\n {2}baoboo setup/;
    expect(r.text).toMatch(new RegExp(`Step 2 of 4: ${says.source}`));
    expect(r.out.at(-1)).toMatch(new RegExp(`^Not finished yet\\. ${says.source}$`));
    expect(r.text).not.toMatch(/^Done\./m);
    expect(r.text).not.toContain("say this in it");
    expect(r.text).not.toContain("!baoboo share");
  });
  it("no Claude Code at all: the not-found sentence, not 'Done.'", async () => {
    const r = await run({ hostsFound: () => [] });
    expect(r.out.at(-1)).toBe(`Not finished yet. ${CLAUDE_NOT_FOUND}`);
    expect(r.text).not.toMatch(/^Done\./m);
  });
  it("Claude Code that starts: Done, with the sentence to say", async () => {
    const r = await run({ claudeRuns: async () => true });
    expect(r.out.at(-1)).toMatch(/^Done\. To share a Claude Code conversation, say this in it:/);
    expect(r.text).not.toContain("Claude Code couldn't start");
  });
});

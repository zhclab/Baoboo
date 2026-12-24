// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, usage } from "../src/cli.js";
import { CODRIVE_MEASURED, SANDBOX_FOR_FRIENDS } from "../src/tasks/admission.js";

afterEach(() => vi.restoreAllMocks());

const help = async (): Promise<string> => {
  const w = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await main(["--help"]);
  return w.mock.calls.map((c) => String(c[0])).join("");
};

describe("baoboo help in the stage-1 build", () => {
  it("the switches are what this test assumes: Sandbox off, no measured Co-drive host", () => {
    expect(SANDBOX_FOR_FRIENDS).toBe(false);
    expect(CODRIVE_MEASURED).toHaveLength(0);
  });

  it("#9: offers only the Ask level, and no command that only refuses", async () => {
    const text = await help();
    expect(text).toContain(
      "baoboo allow [<Baoboo ID>] --level ask [--budget low|standard|high] [--chat <id>] [--until YYYY-MM-DD]",
    );
    expect(text).not.toMatch(/sandbox|codrive|co-drive/i);
    expect(text).not.toMatch(/allow --me/);
    expect(text).not.toMatch(/share --keep/);
    expect(text).not.toMatch(/baoboo ai (set|stop|start)\b/);
    expect(text).not.toMatch(/not (available|in this version) yet/);
    expect(text).toContain(
      "baoboo ai remove <Baoboo ID>               remove an AI from this computer",
    );
    expect(text).toMatch(
      /sharing levels: who can use this AI and how\. Each step opens a Baoboo window/,
    );
  });

  it("#7: names Claude Code only, and no word a person should not read", async () => {
    const text = await help();
    expect(text).toContain(
      "Connect this computer. Baoboo also tries to add its tools to Claude Code",
    );
    expect(text).toContain("also sets up Claude Code\n");
    expect(text).not.toMatch(/Codex/);
    expect(usage()).not.toMatch(/\b(daemon|wake|woken|roster|bind)\b/i);
  });
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostsFound } from "../src/commands/tools.js";
import { claudeProgramPath } from "../src/commands/claude-bin.js";
import { CLAUDE_NOT_FOUND } from "../src/commands/setup.js";
import { SETUP_BY_TOKEN } from "@baoboo/protocol";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "first-run-hosts-"));
  dirs.push(d);
  return d;
};
const NO_SYSTEM_FOLDERS: string[] = [];
const fakeClaude = (dir: string): string => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const f = path.join(dir, "claude");
  fs.writeFileSync(f, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return f;
};

describe("Claude Code is found only when the claude program is found", () => {
  it("no claude program anywhere: not found, whatever else is installed", () => {
    const home = tmp();
    const env = { HOME: home, PATH: path.join(home, "empty") };
    expect(claudeProgramPath({}, env, NO_SYSTEM_FOLDERS)).toBeUndefined();
    expect(
      hostsFound(env, { claudeNeedsProgram: true, claudeFolders: NO_SYSTEM_FOLDERS }),
    ).not.toContain("claude-code");
  });
  it("claude on PATH: found", () => {
    const home = tmp();
    fakeClaude(path.join(home, "bin"));
    const env = { HOME: home, PATH: path.join(home, "bin") };
    expect(
      hostsFound(env, { claudeNeedsProgram: true, claudeFolders: NO_SYSTEM_FOLDERS }),
    ).toContain("claude-code");
  });
  it("claude only in ~/.local/bin (not on this window's PATH): still found, as an absolute path", () => {
    const home = tmp();
    const f = fakeClaude(path.join(home, ".local", "bin"));
    const env = { HOME: home, PATH: path.join(home, "empty") };
    expect(claudeProgramPath({}, env, NO_SYSTEM_FOLDERS)).toBe(f);
    expect(
      hostsFound(env, { claudeNeedsProgram: true, claudeFolders: NO_SYSTEM_FOLDERS }),
    ).toContain("claude-code");
  });
  it("an AI's own stored program that is gone is not replaced by a guess", () => {
    const home = tmp();
    fakeClaude(path.join(home, ".local", "bin"));
    const env = { HOME: home, PATH: path.join(home, "empty") };
    expect(
      claudeProgramPath({ cli_bin: path.join(home, "gone", "claude") }, env, NO_SYSTEM_FOLDERS),
    ).toBeUndefined();
  });
});

describe("the not-found text says what to install and where to run setup again", () => {
  it("names the link, says the Claude app alone is not enough, and sends the owner to a new Terminal window", () => {
    for (const text of [CLAUDE_NOT_FOUND, SETUP_BY_TOKEN.noClaude]) {
      expect(text).toContain("https://claude.com/claude-code");
      expect(text).toContain("The Claude app alone is not enough");
      expect(text).toContain("new Terminal window");
    }
  });
});

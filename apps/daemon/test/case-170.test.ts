// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { afterPairing } from "../src/commands/setup.js";
import {
  hasConfirmationWindow,
  isOwnUseOnly,
  LINUX_EXIT_CODE,
  LINUX_OWN_USE_ONLY,
} from "../src/core/linux-limit.js";
import { waitingSentence } from "../src/session-bind/waiting.js";

afterEach(() => vi.restoreAllMocks());

describe("the sentence and the rule", () => {
  it("is exactly the owner's sentence, plain English, none of the forbidden words", () => {
    expect(LINUX_OWN_USE_ONLY).toBe(
      "On Linux, your AI is for your own use for now. To let friends ask it, connect it on a Mac.",
    );
    expect(LINUX_OWN_USE_ONLY).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
    expect(LINUX_EXIT_CODE).toBe(3);
  });
  it("only macOS has a confirmation window that signs", () => {
    expect(hasConfirmationWindow("darwin")).toBe(true);
    expect(hasConfirmationWindow("win32")).toBe(false);
    expect(isOwnUseOnly("win32")).toBe(true);
    expect(isOwnUseOnly("linux")).toBe(true);
    expect(isOwnUseOnly("freebsd")).toBe(true);
    expect(isOwnUseOnly("darwin")).toBe(false);
  });
});

describe("--help", () => {
  it("states the Linux limit and the exit codes, and no longer promises a typed answer", async () => {
    const w = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await main(["--help"]);
    const text = w.mock.calls.map((c) => String(c[0])).join("");
    expect(text).toContain(LINUX_OWN_USE_ONLY);
    expect(text).toMatch(/exits with code 3/);
    expect(text).not.toMatch(/typed y|you type the answer/);
  });
});

describe("after pairing", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "linux-pairing-"));
  afterEach(() => undefined);
  it("Linux: the limit comes first; a Mac does not say it", () => {
    const lines: string[] = [];
    afterPairing({
      home,
      handle: "11112222",
      env: { HOME: home },
      out: (l) => lines.push(l),
      platform: "linux",
    });
    expect(lines[0]).toBe(LINUX_OWN_USE_ONLY);
    const mac: string[] = [];
    afterPairing({
      home,
      handle: "11112222",
      env: { HOME: home },
      out: (l) => mac.push(l),
      platform: "darwin",
    });
    expect(mac.join("\n")).not.toContain(LINUX_OWN_USE_ONLY);
    fs.rmSync(home, { recursive: true, force: true });
  });
});

describe("friends who wrote", () => {
  const list = [{ id: "a", name: "Ann", handle: "33334444", since: "t" }];
  it("Linux: no command to run, the sentence instead; elsewhere the old line", () => {
    const f = (h: string) => `${h.slice(0, 4)} ${h.slice(4)}`;
    const linux = waitingSentence(list, f, "linux");
    expect(linux).toContain(LINUX_OWN_USE_ONLY);
    expect(linux).not.toContain("baoboo allow");
    expect(waitingSentence(list, f, "darwin")).toContain("To review them, type: baoboo allow");
  });
});

describe("install.sh", () => {
  it("says the limit on Linux only, once, before downloading", () => {
    const sh = fs.readFileSync(path.resolve(__dirname, "../packaging/install.sh"), "utf8");
    const guard = `if [ "$(uname -s 2>/dev/null)" = "Linux" ]; then\n  say "${LINUX_OWN_USE_ONLY}"\nfi`;
    expect(sh.split(guard)).toHaveLength(2);
    expect(sh.indexOf(guard)).toBeLessThan(sh.indexOf('say "Downloading Baoboo'));
  });
});

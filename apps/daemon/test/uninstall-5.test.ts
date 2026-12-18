// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const swap = vi.hoisted(() => ({ run: undefined as undefined | (() => void) }));
vi.mock("../src/core/pending-revokes.js", async (orig) => {
  const real = await orig<typeof import("../src/core/pending-revokes.js")>();
  return {
    ...real,
    selfRevoke: async (...a: Parameters<typeof real.selfRevoke>) => {
      swap.run?.();
      return real.selfRevoke(...a);
    },
  };
});

import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";
import { shownCommands } from "../src/commands/app-entry.js";

const dirs: string[] = [];
afterEach(() => {
  swap.run = undefined;
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

function scratch(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uninst-a-")));
  dirs.push(d);
  return d;
}
function baobooHome(home: string): void {
  new ConfigStore(home).upsertAgent(
    {
      handle: "11112222",
      actor_id: "01a",
      device_id: "d1",
      driver: "claude-code" as const,
      wake: ["channel" as const, "headless" as const],
      file_roots: [],
    },
    "http://127.0.0.1:1",
  );
}
function parse(file: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    const i = l.indexOf("=");
    if (i > 0) r[l.slice(0, i)] = l.slice(i + 1);
  }
  return r;
}
async function run(
  d: string,
  home: string,
  o: { answer?: string; deleteKeys?: boolean; ask?: () => Promise<string>; noResult?: boolean },
): Promise<{ out: string; result?: Record<string, string>; code: number }> {
  const resultFile = path.join(d, "result");
  const out: string[] = [];
  const code = await uninstallCommand({
    home,
    deleteKeys: o.deleteKeys ?? true,
    yes: false,
    ask: o.ask ?? (async () => o.answer ?? "yes"),
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome: d,
      isTty: false,
    },
    out: (l: string) => out.push(l),
    env: o.noResult ? {} : { BAOBOO_UNINSTALL_RESULT: resultFile },
  } as never);
  return {
    out: out.join("\n"),
    code,
    result: fs.existsSync(resultFile) ? parse(resultFile) : undefined,
  };
}

it("deleted: the folder is gone and the file says so, with the resolved folder", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  const r = await run(d, home, {});
  expect(fs.existsSync(home)).toBe(false);
  expect(r.result).toMatchObject({ home, verdict: "deleted" });
});

it("declined: the answer was no, the folder stays, the verdict says declined and what is left", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  const r = await run(d, home, { answer: "no" });
  expect(fs.existsSync(home)).toBe(true);
  expect(r.result?.verdict).toBe("declined");
  expect(r.result?.home).toBe(home);
  expect(r.result?.left).toBeTruthy();
});

it("kept: a plain removal (no --delete-keys) keeps the folder and says kept", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  const r = await run(d, home, { deleteKeys: false });
  expect(fs.existsSync(home)).toBe(true);
  expect(r.result).toMatchObject({ home, verdict: "kept" });
});

it("refused: a link at the data path is never followed or deleted", async () => {
  const d = scratch();
  const real = path.join(d, "real");
  baobooHome(real);
  const home = path.join(d, ".baoboo");
  fs.symlinkSync(real, home);
  const r = await run(d, home, {});
  expect(fs.existsSync(path.join(real, "config.yaml"))).toBe(true);
  expect(r.result?.verdict).toBe("refused");
});

it("refused: a folder that is not Baoboo's is kept, and said so", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "mine.txt"), "x");
  const r = await run(d, home, {});
  expect(fs.existsSync(path.join(home, "mine.txt"))).toBe(true);
  expect(r.result?.verdict).toBe("refused");
});

it("a BAOBOO_HOME with a .. part is refused for deletion; nothing is deleted, either folder", async () => {
  const d = scratch();
  const deep = path.join(d, "deep", "deeper");
  fs.mkdirSync(deep, { recursive: true });
  fs.symlinkSync(deep, path.join(d, "alias"));
  const real = path.join(d, "deep", ".baoboo");
  baobooHome(real);
  const decoy = path.join(d, ".baoboo");
  baobooHome(decoy);
  const odd = `${path.join(d, "alias")}/../.baoboo`;
  const out: string[] = [];
  const resultFile = path.join(d, "result");
  const code = await uninstallCommand({
    home: real,
    rawHome: odd,
    deleteKeys: true,
    yes: true,
    ask: async () => "yes",
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome: d,
      isTty: false,
    },
    out: (l: string) => out.push(l),
    env: { BAOBOO_UNINSTALL_RESULT: resultFile },
  } as never);
  expect(code).toBe(1);
  expect(out.join("\n")).toContain('has a ".." part');
  expect(fs.existsSync(path.join(real, "config.yaml"))).toBe(true);
  expect(fs.existsSync(path.join(decoy, "config.yaml"))).toBe(true);
  expect(parse(resultFile).verdict).toBe("refused");
});

it("a swap DURING the logout stops all deletion, the default-home cleanup too, and the verdict is refused", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  fs.writeFileSync(path.join(home, "roster-hwm"), "1");
  swap.run = () => {
    fs.renameSync(home, path.join(d, "moved"));
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, "mine.txt"), "someone else's");
  };
  const r = await run(d, home, {});
  expect(fs.readFileSync(path.join(home, "mine.txt"), "utf8")).toBe("someone else's");
  expect(fs.existsSync(path.join(d, "moved", "config.yaml"))).toBe(true);
  expect(r.out).toContain(`The folder at ${home} changed while Baoboo was waiting.`);
  expect(r.result?.verdict).toBe("refused");
});

it("without BAOBOO_UNINSTALL_RESULT nothing is written and nothing breaks", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  const r = await run(d, home, { noResult: true });
  expect(r.result).toBeUndefined();
  expect(fs.existsSync(home)).toBe(false);
});

it("New 6: with no launcher, the line that finishes setup is a command that can be pasted (the bundled program)", () => {
  const entry = "/Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs";
  const shown = shownCommands(
    { BAOBOO_ENTRY: entry },
    "Once Claude Code starts, run this command to finish setup:\n  baoboo setup",
  );
  expect(shown).toContain(`${entry} setup`);
  expect(shown).toContain(process.execPath);
  expect(shown).not.toMatch(/\n {2}baoboo setup/);
});

it("sweep (setup.ts 183): the doctor line and the setup line both name the bundled program when there is no launcher", async () => {
  const { claudeDoesNotRun } = await import("../src/commands/setup.js");
  const entry = "/Applications/Baoboo.app/Contents/Resources/sidecar/main.mjs";
  const shown = shownCommands({ BAOBOO_ENTRY: entry }, claudeDoesNotRun());
  expect(shown).toContain(`${entry} doctor`);
  expect(shown).toContain(`${entry} setup`);
  expect(shown).not.toMatch(/\n {2}baoboo (doctor|setup)/);
});

// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  stateLeft: [] as string[],
  logoutProblem: undefined as undefined | { line: string; file: string },
}));
vi.mock("../src/core/local-leftovers.js", async (orig) => {
  const real = await orig<typeof import("../src/core/local-leftovers.js")>();
  return { ...real, removeHomeStateFiles: () => fake.stateLeft };
});
vi.mock("../src/commands/logout.js", async (orig) => {
  const real = await orig<typeof import("../src/commands/logout.js")>();
  return {
    ...real,
    logoutCommand: async (o: { problems?: (l: string, f?: string) => void }) => {
      if (fake.logoutProblem) o.problems?.(fake.logoutProblem.line, fake.logoutProblem.file);
      return [];
    },
  };
});
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";

const dirs: string[] = [];
afterEach(() => {
  fake.stateLeft = [];
  fake.logoutProblem = undefined;
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

function setup(): { d: string; home: string } {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uninst-b-")));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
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
  return { d, home };
}

async function run(
  d: string,
  home: string,
  answer: string,
  extra: Record<string, unknown> = {},
): Promise<{ code: number; text: string; verdict: string; out: string[] }> {
  const resultFile = path.join(d, `result-${Math.random().toString(36).slice(2)}`);
  const out: string[] = [];
  const code = await uninstallCommand({
    home,
    deleteKeys: true,
    yes: false,
    ask: async () => answer,
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome: d,
      isTty: false,
    },
    out: (l: string) => out.push(l),
    env: { BAOBOO_UNINSTALL_RESULT: resultFile },
    ...extra,
  } as never);
  const text = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, "utf8") : "";
  return { code, text, verdict: /^verdict=(.*)$/m.exec(text)?.[1] ?? "", out };
}

it("112: a file outside the folder that stays is checked again on the next run; 'deleted' only when it is gone", async () => {
  const { d, home } = setup();
  const stuck = path.join(d, "outside", "stuck-file");
  fs.mkdirSync(path.join(stuck, "inner"), { recursive: true });
  fake.stateLeft = [stuck];
  const first = await run(d, home, "yes");
  expect(first.verdict).toBe("incomplete");
  expect(first.code).toBe(3);
  expect(fs.existsSync(home)).toBe(false);
  fake.stateLeft = [];
  const second = await run(d, home, "yes");
  expect(second.verdict).toBe("incomplete");
  expect(second.code).toBe(3);
  expect(second.text).toContain(stuck);
  expect(second.out.join("\n")).toContain(stuck);
  fs.rmSync(stuck, { recursive: true });
  const third = await run(d, home, "yes");
  expect(third.verdict).toBe("deleted");
  expect(third.code).toBe(0);
  const fourth = await run(d, home, "yes");
  expect(fourth.verdict).toBe("deleted");
});

it("a file the folder's own deletion removes does not count as left", async () => {
  const { d, home } = setup();
  const inside = path.join(home, "migrate", "backup-1");
  fs.mkdirSync(inside, { recursive: true });
  fake.logoutProblem = { line: `A backup copy could not be removed: ${inside}.`, file: inside };
  const r = await run(d, home, "yes");
  expect(r.verdict).toBe("deleted");
  expect(r.code).toBe(0);
  expect(r.out.join("\n")).not.toContain("could not remove everything outside");
});

it("a leftover outside the folder named by logout still makes it incomplete, said after the deletion", async () => {
  const { d, home } = setup();
  const outside = path.join(d, "outside-mark");
  fs.mkdirSync(path.join(outside, "x"), { recursive: true });
  fake.logoutProblem = { line: `A file could not be removed: ${outside}.`, file: outside };
  const r = await run(d, home, "yes");
  expect(r.verdict).toBe("incomplete");
  expect(r.out.join("\n")).toContain(outside);
});

it("265: after 'no' only the approved line follows, no second generic command", async () => {
  const { d, home } = setup();
  const r = await run(d, home, "no", { env: {} });
  const text = r.out.join("\n");
  expect(text).toContain("run the same removal command again");
  expect(text).not.toMatch(/To remove Baoboo's local data, run/);
  expect(text.match(/uninstall --delete-keys/g)).toBeNull();
});

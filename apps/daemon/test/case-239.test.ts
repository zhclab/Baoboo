// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";

const dirs: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});
function scratch(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "uninstall-key-")));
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
async function plain(d: string, home: string, answer: string) {
  const out: string[] = [];
  const resultFile = path.join(d, "result");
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
  } as never);
  return {
    code,
    out: out.join("\n"),
    result: fs.existsSync(resultFile) ? parse(resultFile) : undefined,
  };
}

it("through the real CLI entry a BAOBOO_HOME with a .. part deletes nothing", async () => {
  const d = scratch();
  fs.mkdirSync(path.join(d, "sub"));
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  process.env.BAOBOO_HOME = `${d}/sub/../.baoboo`;
  process.env.BAOBOO_UNINSTALL_RESULT = path.join(d, "result");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const code = await main(["uninstall", "--delete-keys", "--yes"]);
  expect(code).not.toBe(0);
  expect(fs.existsSync(path.join(home, "config.yaml"))).toBe(true);
});

it("after no, the answer names the folder kept and the way back", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  baobooHome(home);
  const r = await plain(d, home, "no");
  expect(r.out).toContain("If you change your mind, run the same removal command again.");
  expect(fs.existsSync(home)).toBe(true);
  expect(r.result?.verdict).toBe("declined");
});

it("a dangling link where the folder was is a refusal, never deleted", async () => {
  const d = scratch();
  const home = path.join(d, ".baoboo");
  fs.symlinkSync(path.join(d, "nowhere"), home);
  const r = await plain(d, home, "yes");
  expect(r.result?.verdict).not.toBe("deleted");
  expect(fs.lstatSync(home).isSymbolicLink()).toBe(true);
});

it("the pending-revokes settlement writes nothing when the folder is no longer the one that was checked", async () => {
  const { flushPendingRevokes, queuePendingRevoke, PENDING_REVOKES_FILE } =
    await import("../src/core/pending-revokes.js");
  const { HomeChangedError } = await import("../src/core/home-changed.js");
  const d = scratch();
  const home = path.join(d, ".baoboo");
  fs.mkdirSync(home);
  const key = path.join(d, "device.key");
  fs.writeFileSync(key, "k");
  queuePendingRevoke(
    home,
    { device_id: "d1", handle: "11112222", server: "http://127.0.0.1:1" },
    key,
  );
  const before = fs.readFileSync(path.join(home, PENDING_REVOKES_FILE), "utf8");
  let calls = 0;
  const guard = () => {
    if (++calls > 0) throw new HomeChangedError();
  };
  await expect(
    flushPendingRevokes(home, {
      force: true,
      guard,
      requestMs: 200,
      fetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    }),
  ).rejects.toBeInstanceOf(HomeChangedError);
  expect(fs.readFileSync(path.join(home, PENDING_REVOKES_FILE), "utf8")).toBe(before);
});

it("a refused folder says exactly: Check which folder Baoboo uses.", async () => {
  const { homeRefusal } = await import("../src/commands/uninstall.js");
  expect(homeRefusal("/x/.baoboo", "link")).toBe(
    "/x/.baoboo points to another folder, so Baoboo left it in place. Check which folder Baoboo uses.",
  );
  expect(homeRefusal("/x/.baoboo", "unverified")).toBe(
    "Baoboo left /x/.baoboo in place because it couldn't verify the folder. Check which folder Baoboo uses.",
  );
});

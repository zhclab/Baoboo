// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { uninstallCommand } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";
import { anchorRoot } from "../src/session-bind/roster-anchor.js";
import { hostRulesWitnessFile } from "../src/session-bind/host-rules.js";
import { hostWatchWitnessFile } from "../src/session-bind/host-watch.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};
function scratch() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-uninst-"));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  new ConfigStore(home).upsertAgent(AGENT, "https://api.heybaoboo.com");
  return { d, home };
}
async function uninstall(home: string, userHome: string, lines: string[] = []) {
  return uninstallCommand({
    home,
    deleteKeys: true,
    yes: true,
    deps: {
      service: async () => "none",
      stopBackground: async () => "timeout",
      stopPid: () => false,
      userHome,
      isTty: false,
    },
    out: (l: string) => void lines.push(l),
    env: {},
    execPath: "/Applications/Baoboo.app/Contents/MacOS/baoboo-node",
  });
}
function plant(names: string[]): string[] {
  const root = anchorRoot()!;
  const files = names.flatMap((n) => [
    hostRulesWitnessFile(n, root),
    hostWatchWitnessFile(n, root),
  ]);
  for (const f of files) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "{}");
  }
  return files;
}

describe("uninstall --delete-keys and the host-rules / host-watch witnesses", () => {
  it("the home's witnesses are gone afterwards", async () => {
    const { d, home } = scratch();
    const files = plant([home]);
    await uninstall(home, d);
    expect(fs.existsSync(home)).toBe(false);
    expect(files.filter((f) => fs.existsSync(f))).toEqual([]);
  });
  it("(uninstall fault b): the home named through a link is never deleted: the link, its target, the keys and the witnesses stay, and the answer says so", async () => {
    const { d, home } = scratch();
    const link = path.join(d, "link-baoboo");
    fs.symlinkSync(home, link);
    const real = fs.realpathSync(home);
    const files = plant([home, link, real]);
    const lines: string[] = [];
    await uninstall(link, d, lines);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(home, "config.yaml"))).toBe(true);
    expect(files.filter((f) => fs.existsSync(f)).length).toBe(files.length);
    const t = lines.join("\n");
    expect(t).toContain(`${link} points to another folder, so Baoboo left it in place.`);
    expect(t).not.toMatch(
      /Then run again|baoboo uninstall --delete-keys\n.*baoboo uninstall --delete-keys/s,
    );
  });
  it("a folder with no Baoboo file of its own is not verified and is left, with no retry loop", async () => {
    const { d } = scratch();
    const stray = path.join(d, "stray");
    fs.mkdirSync(stray);
    fs.writeFileSync(path.join(stray, "mine.txt"), "x");
    const lines: string[] = [];
    await uninstall(stray, d, lines);
    expect(fs.existsSync(path.join(stray, "mine.txt"))).toBe(true);
    const t = lines.join("\n");
    expect(t).toContain("couldn't verify the folder");
    expect(t).not.toContain("To remove Baoboo's local data, run");
  });
  it("a witness of another folder stays", async () => {
    const { d, home } = scratch();
    const [other] = plant([path.join(d, "elsewhere")]);
    await uninstall(home, d);
    expect(fs.existsSync(other!)).toBe(true);
  });
});

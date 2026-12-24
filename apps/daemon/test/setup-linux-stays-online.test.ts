// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodePairingToken } from "@baoboo/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  installLoginService,
  rememberServiceChoice,
  unitPath,
  type ServiceDeps,
} from "../src/commands/service.js";
import { installService, setupCommand, type SetupDeps } from "../src/commands/setup.js";
import { ConfigStore } from "../src/core/config.js";
import { versionInfo } from "../src/version.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "b2-"));
  dirs.push(d);
  return d;
};

const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};

interface State {
  systemd: boolean;
  linger: boolean;
  screen: boolean;
  declined: boolean;
}

function computer(s: State) {
  const userHome = tmp();
  const home = tmp();
  const script = path.join(userHome, "baoboo.mjs");
  fs.writeFileSync(script, "");
  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    USER: "me",
    PATH: "/usr/bin:/bin",
    BAOBOO_ENTRY: script,
    XDG_RUNTIME_DIR: "/run/user/1000",
    ...(s.screen ? { DISPLAY: ":0" } : {}),
  };
  const file = unitPath(userHome, env);
  let enabled = false;
  const deps: ServiceDeps = {
    platform: "linux",
    userHome,
    uid: 1000,
    env,
    launchctl: async () => ({ code: 1, out: "" }),
    loginctl: async () => ({ code: 0, out: `Linger=${s.linger ? "yes" : "no"}\n` }),
    systemctl: async (a) => {
      if (!s.systemd) return { code: 1, out: "Failed to connect to bus" };
      if (a[0] === "enable") enabled = true;
      if (a[0] === "show")
        return {
          code: 0,
          out: `LoadState=loaded\nUnitFileState=${enabled ? "enabled" : "disabled"}\nNeedDaemonReload=no\nFragmentPath=${file}\nActiveState=active\nResult=success\n`,
        };
      return { code: 0, out: "" };
    },
  };
  const reset = (): void => {
    fs.rmSync(file, { force: true });
    enabled = false;
  };
  if (s.declined) rememberServiceChoice(home, "off");
  const unit = (): string | undefined =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  const pairDoor = async (): Promise<string[]> => {
    const out: string[] = [];
    await installLoginService({ home, deps, env, argv1: script, out: (l) => out.push(l) });
    return out;
  };
  const setupDoor = async (short = false): Promise<string[]> => {
    const out: string[] = [];
    const add = () => new ConfigStore(home).upsertAgent(AGENT, "https://audit.example.invalid");
    if (!short) add();
    const d: SetupDeps = {
      pair: async () => void add(),
      openUrl: () => undefined,
      connect: () => undefined,
      hostsFound: () => [],
      service: (_sub, o) => installService(o.home, { deps, env, argv1: script }),
      ready: async () =>
        unit()
          ? { code: 0, reason: "ready", version: versionInfo().version }
          : { code: 1, reason: "no_reply" },
      confirmFriends: async () => "none",
      nodeVersion: "22.12.0",
      platform: "linux",
    };
    await setupCommand({
      home,
      env,
      deps: d,
      out: (l) => out.push(l),
      ...(short ? { token: encodePairingToken(new Uint8Array(16).fill(7)) } : {}),
    });
    return out;
  };
  return { home, unit, reset, pairDoor, setupDoor };
}

const YES = [true, false];
const STATES: State[] = YES.flatMap((systemd) =>
  YES.flatMap((linger) =>
    YES.flatMap((screen) => YES.map((declined) => ({ systemd, linger, screen, declined }))),
  ),
);
const TMUX = "in tmux or screen";
const LINGER = "stops when you log out, and after a restart";

describe("setup on Linux keeps the AI online exactly as pair does", () => {
  it("every state, both wordings, first and second run", async () => {
    let cases = 0;
    for (const s of STATES)
      for (const short of YES) {
        const c = computer(s);
        const paired = (await c.pairDoor()).join("\n");
        const byPair = c.unit();
        c.reset();
        const lines = await c.setupDoor(short);
        const said = lines.join("\n");
        const at = JSON.stringify({ ...s, short, said });
        expect(c.unit(), at).toBe(byPair);
        expect(c.unit() !== undefined, at).toBe(s.systemd && !s.declined);
        const lingerDue = s.systemd && !s.declined && !s.linger && !s.screen;
        const tmuxDue = !s.systemd && !s.declined;
        for (const [text, due] of [
          [LINGER, lingerDue],
          [TMUX, tmuxDue],
        ] as const) {
          expect(paired.includes(text), at).toBe(due);
          expect(said.includes(text), at).toBe(due);
        }
        if (lingerDue) expect(said, at).toContain("loginctl enable-linger $USER");
        if (c.unit() === undefined) {
          expect(lines.at(-1), at).toBe(
            "Baoboo is not running in the background. Next, run:\n  baoboo run",
          );
        } else if (!short)
          expect(said, at).toContain("Step 3 of 4: Baoboo is set to start when you log in.");
        const again = (await c.setupDoor(short)).join("\n");
        expect(c.unit(), at).toBe(byPair);
        expect(again.includes(LINGER), at).toBe(lingerDue);
        cases++;
      }
    expect(cases).toBe(32);
  }, 60_000);

  it("no systemd: no advice that cannot work yet is given as the fix", async () => {
    const c = computer({ systemd: false, linger: true, screen: false, declined: false });
    const said = (await c.pairDoor()).join("\n");
    expect(said).toContain(TMUX);
    expect(said).not.toContain("To fix:");
  });
});

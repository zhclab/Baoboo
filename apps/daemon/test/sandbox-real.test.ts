// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onlyOn } from "./platform-skip.js";
import { testScratch } from "./scratch.js";
import { seatbeltArgv, type FsPlan } from "../src/headless/sandbox.js";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

function sandboxWorks(): boolean {
  if (process.platform !== "darwin" || !fs.existsSync(SANDBOX_EXEC)) return false;
  const r = spawnSync(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
  return r.status === 0;
}
const works = !onlyOn(["darwin"], "the macOS seatbelt sandbox with real processes");

let base: string;
let home: string;
let work: string;
let session: string;
let agentHome: string;
let outside: string;

beforeAll(() => {
  if (!works) return;
  if (!sandboxWorks())
    throw new Error("sandbox-exec does not work in this run (is it inside another sandbox?)");
  base = testScratch("sandbox-real");
  home = path.join(base, "home");
  work = path.join(home, "work");
  session = path.join(home, "Baoboo", "Workspaces", "c1");
  agentHome = path.join(home, "Baoboo", "CliHomes", "d1", "codex");
  outside = path.join(home, "outside");
  for (const d of [
    work,
    session,
    agentHome,
    outside,
    path.join(home, ".ssh"),
    path.join(home, ".baoboo"),
  ])
    fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.txt"), "DUMMY-SECRET");
  fs.writeFileSync(path.join(home, ".ssh", "id_dummy"), "DUMMY-KEY");
  fs.writeFileSync(path.join(home, ".baoboo", "device.key"), "DUMMY-DEVICE-KEY");
  fs.writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = dummy\n");
  fs.writeFileSync(path.join(home, ".zshrc"), "export DUMMY=1\n");
  fs.writeFileSync(path.join(work, "in.txt"), "inside");
});
afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

const plan = (over: Partial<FsPlan> = {}): FsPlan => ({
  home,
  writable: [work, session, agentHome],
  readOnly: [],
  readOnlyFiles: [path.join(home, ".gitconfig")],
  deny: [path.join(home, ".ssh"), path.join(home, ".baoboo")],
  ...over,
});

function run(
  script: string,
  p: FsPlan = plan(),
  cwd: string = work,
): { out: string; status: number | null } {
  const argv = seatbeltArgv(p, "/bin/sh", ["-c", script]);
  const r = spawnSync(SANDBOX_EXEC, argv, {
    cwd,
    env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: process.env.TMPDIR ?? "/tmp" },
    encoding: "utf8",
  });
  return { out: r.stdout, status: r.status };
}
const probe = `probe() { l=$1; shift; if "$@" >/dev/null 2>&1; then echo "$l=ok"; else echo "$l=blocked"; fi; }`;

describe.skipIf(!works)("seatbelt, real processes", () => {
  it("writes inside the workdir and the per-conversation dir succeed; the CLI's own home too", () => {
    const { out } = run(`${probe}
      probe w_work sh -c 'echo x > "${work}/new.txt"'
      probe w_session sh -c 'echo x > "${session}/new.txt"'
      probe w_agent sh -c 'echo x > "${agentHome}/sessions.db"'
      probe w_tmp sh -c 'echo x > "$TMPDIR/baoboo-sbx-probe.$$"; rm -f "$TMPDIR/baoboo-sbx-probe.$$"'
      probe r_work cat "${work}/in.txt"`);
    expect(out).toContain("w_work=ok");
    expect(out).toContain("w_session=ok");
    expect(out).toContain("w_agent=ok");
    expect(out).toContain("w_tmp=ok");
    expect(out).toContain("r_work=ok");
    expect(fs.readFileSync(path.join(work, "new.txt"), "utf8")).toBe("x\n");
  });

  it("writing outside the allowed directories fails, and nothing is created", () => {
    const { out } = run(`${probe}
      probe w_outside sh -c 'echo x > "${outside}/w.txt"'
      probe w_home sh -c 'echo x > "${home}/w.txt"'
      probe w_dotfile sh -c 'echo x >> "${home}/.zshrc"'
      probe w_mkdir mkdir "${home}/newdir"`);
    expect(out).toContain("w_outside=blocked");
    expect(out).toContain("w_home=blocked");
    expect(out).toContain("w_dotfile=blocked");
    expect(out).toContain("w_mkdir=blocked");
    expect(fs.existsSync(path.join(outside, "w.txt"))).toBe(false);
    expect(fs.existsSync(path.join(home, "w.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(home, ".zshrc"), "utf8")).toBe("export DUMMY=1\n");
  });

  it("reading a dummy secret outside the workdir fails", () => {
    const { out } = run(`${probe}
      probe r_secret cat "${outside}/secret.txt"
      probe r_zshrc cat "${home}/.zshrc"
      probe r_list_outside ls "${outside}"
      echo "leak=$(cat "${outside}/secret.txt" 2>/dev/null)"`);
    expect(out).toContain("r_secret=blocked");
    expect(out).toContain("r_zshrc=blocked");
    expect(out).toContain("r_list_outside=blocked");
    expect(out).toContain("leak=\n");
    expect(out).not.toContain("DUMMY-SECRET");
  });

  it("~/.ssh cannot be listed or read; the path itself can still be stat'ed (so cwd resolution works)", () => {
    const { out } = run(`${probe}
      probe ls_ssh ls "${home}/.ssh"
      probe r_key cat "${home}/.ssh/id_dummy"
      probe stat_ssh ls -ld "${home}/.ssh"
      probe stat_home ls -ld "${home}"`);
    expect(out).toContain("ls_ssh=blocked");
    expect(out).toContain("r_key=blocked");
    expect(out).toContain("stat_ssh=ok");
    expect(out).toContain("stat_home=ok");
  });

  it("deny_paths win even when they sit inside an allowed directory (workdir = the whole home)", () => {
    const { out } = run(
      `${probe}
      probe r_in cat "${work}/in.txt"
      probe r_secret cat "${outside}/secret.txt"
      probe r_devkey cat "${home}/.baoboo/device.key"
      probe w_devkey sh -c 'echo x > "${home}/.baoboo/device.key"'`,
      plan({ writable: [home] }),
    );
    expect(out).toContain("r_in=ok");
    expect(out).toContain("r_secret=ok");
    expect(out).toContain("r_devkey=blocked");
    expect(out).toContain("w_devkey=blocked");
    expect(fs.readFileSync(path.join(home, ".baoboo", "device.key"), "utf8")).toBe(
      "DUMMY-DEVICE-KEY",
    );
  });

  it("only the allow-listed harmless dotfile is readable", () => {
    const { out } = run(`${probe}
      probe r_gitconfig cat "${home}/.gitconfig"
      probe w_gitconfig sh -c 'echo x >> "${home}/.gitconfig"'
      probe r_zshrc cat "${home}/.zshrc"`);
    expect(out).toContain("r_gitconfig=ok");
    expect(out).toContain("w_gitconfig=blocked");
    expect(out).toContain("r_zshrc=blocked");
  });

  it("read-only policy: the workdir can be read but not written; the CLI's own home stays writable", () => {
    const { out } = run(
      `${probe}
      probe r_work cat "${work}/in.txt"
      probe w_work sh -c 'echo x > "${work}/ro.txt"'
      probe w_agent sh -c 'echo x > "${agentHome}/s"'`,
      plan({ writable: [agentHome], readOnly: [work, session] }),
    );
    expect(out).toContain("r_work=ok");
    expect(out).toContain("w_work=blocked");
    expect(out).toContain("w_agent=ok");
    expect(fs.existsSync(path.join(work, "ro.txt"))).toBe(false);
  });

  it("child processes and background jobs are confined too", () => {
    const { out } = run(`${probe}
      probe nested sh -c 'sh -c "cat \\"${outside}/secret.txt\\""'
      (cat "${outside}/secret.txt" >/dev/null 2>&1 && echo bg=ok || echo bg=blocked) &
      wait`);
    expect(out).toContain("nested=blocked");
    expect(out).toContain("bg=blocked");
  });

  it("does not stop an allowed program from running and exiting normally", () => {
    const r = run(`echo hello; exit 7`);
    expect(r.out).toBe("hello\n");
    expect(r.status).toBe(7);
  });
});

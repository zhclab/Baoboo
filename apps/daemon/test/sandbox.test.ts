// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  HARMLESS_DOTFILES,
  bwrapArgv,
  chooseSandbox,
  claudePermissionMode,
  claudeSandboxSettings,
  seatbeltArgv,
  seatbeltProfile,
  type FsPlan,
  type SandboxAvailability,
} from "../src/headless/sandbox.js";

const plan: FsPlan = {
  home: "/HOME",
  writable: ["/HOME/work", "/HOME/Baoboo/Workspaces/c1", "/HOME/Baoboo/CliHomes/d1/codex"],
  readOnly: ["/HOME/.local/bin"],
  readOnlyFiles: ["/HOME/.gitconfig"],
  deny: ["/HOME/.ssh", "/HOME/.baoboo"],
};

describe("seatbelt profile", () => {
  it("is a fixed text for a given shape and never contains a path", () => {
    const p = seatbeltProfile({ rw: 2, ro: 1, files: 1, deny: 2 });
    expect(p).toMatchInlineSnapshot(`
      ";; Baoboo headless sandbox: writes only to the allow-list; no reads of $HOME except the allow-list.
      (version 1)
      (allow default)
      (deny file-write* (subpath "/"))
      (allow file-write* (subpath (param "RW0")) (subpath (param "RW1")) (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$"))
      (deny file-read* (subpath (param "HOME")) (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))
      (allow file-read* (subpath (param "RW0")) (subpath (param "RW1")) (subpath (param "RO0")) (literal (param "FILE0")))
      (allow file-read-metadata (subpath (param "HOME")) (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))
      (deny file-read* file-write* (subpath (param "DENY0")) (subpath (param "DENY1")))
      "
    `);
    expect(p).not.toMatch(/\/HOME|zw|\.ssh/);
  });

  it("puts the deny list last (later rules win) and omits it when empty", () => {
    const lines = seatbeltProfile({ rw: 1, ro: 0, files: 0, deny: 1 }).trim().split("\n");
    expect(lines.at(-1)).toContain("deny file-read* file-write*");
    expect(seatbeltProfile({ rw: 1, ro: 0, files: 0, deny: 0 })).not.toContain("DENY");
  });

  it("passes every path as a -D parameter, in plan order, and keeps the command argv intact", () => {
    const argv = seatbeltArgv(plan, "/opt/codex", ["exec", "--json", "-"]);
    expect(argv[0]).toBe("-p");
    expect(argv.slice(2)).toEqual([
      "-D",
      "HOME=/HOME",
      "-D",
      "RW0=/HOME/work",
      "-D",
      "RW1=/HOME/Baoboo/Workspaces/c1",
      "-D",
      "RW2=/HOME/Baoboo/CliHomes/d1/codex",
      "-D",
      "RO0=/HOME/.local/bin",
      "-D",
      "FILE0=/HOME/.gitconfig",
      "-D",
      "DENY0=/HOME/.ssh",
      "-D",
      "DENY1=/HOME/.baoboo",
      "/opt/codex",
      "exec",
      "--json",
      "-",
    ]);
    expect(argv[1]).not.toContain("/HOME");
  });

  it("does not let a path with spaces or quotes alter the profile", () => {
    const evil: FsPlan = {
      ...plan,
      writable: ['/x") (allow file-read* (subpath "/'],
      readOnly: [],
      readOnlyFiles: [],
      deny: [],
    };
    const argv = seatbeltArgv(evil, "/bin/true", []);
    expect(argv[1]).not.toContain('allow file-read* (subpath "/")');
    expect(argv).toContain('RW0=/x") (allow file-read* (subpath "/');
  });

  it("only harmless dotfiles are on the read allow-list", () => {
    expect([...HARMLESS_DOTFILES]).toContain(".gitconfig");
    for (const f of HARMLESS_DOTFILES)
      expect(f).not.toMatch(/ssh|aws|gnupg|netrc|npmrc|zsh|bash|history|env/i);
  });
});

describe("bwrap argv (untested on a real Linux machine)", () => {
  it("masks home, binds the allow-list back, and denies last", () => {
    const argv = bwrapArgv({ ...plan, maskDirs: ["/home", "/mnt"] }, "codex", ["exec", "-"]);
    expect(argv).toMatchInlineSnapshot(`
      [
        "--die-with-parent",
        "--new-session",
        "--unshare-pid",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--tmpfs",
        "/home",
        "--tmpfs",
        "/mnt",
        "--tmpfs",
        "/HOME",
        "--ro-bind-try",
        "/HOME/.local/bin",
        "/HOME/.local/bin",
        "--ro-bind-try",
        "/HOME/.gitconfig",
        "/HOME/.gitconfig",
        "--bind",
        "/HOME/work",
        "/HOME/work",
        "--bind",
        "/HOME/Baoboo/Workspaces/c1",
        "/HOME/Baoboo/Workspaces/c1",
        "--bind",
        "/HOME/Baoboo/CliHomes/d1/codex",
        "/HOME/Baoboo/CliHomes/d1/codex",
        "--tmpfs",
        "/HOME/.ssh",
        "--tmpfs",
        "/HOME/.baoboo",
        "--",
        "codex",
        "exec",
        "-",
      ]
    `);
    const tmpfsHome = argv.indexOf("/HOME");
    expect(argv.indexOf("--bind")).toBeGreaterThan(tmpfsHome);
    expect(argv.lastIndexOf("--tmpfs")).toBeGreaterThan(argv.lastIndexOf("--bind"));
  });
});

describe("claude sandbox settings", () => {
  it("matches the configuration", () => {
    expect(
      claudeSandboxSettings({
        execPolicy: "allow",
        denyPaths: ["~/.ssh", "~/.baoboo/"],
        workdir: "/w",
      }),
    ).toEqual({
      disableAllHooks: true,
      sandbox: {
        enabled: true,
        allowUnsandboxedCommands: false,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        filesystem: { denyRead: ["~/.ssh", "~/.baoboo"], allowRead: ["/w"] },
      },
      permissions: {
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        deny: ["Read(~/.ssh/**)", "Edit(~/.ssh/**)", "Read(~/.baoboo/**)", "Edit(~/.baoboo/**)"],
      },
    });
  });
  it("confirm turns off auto-allow for sandboxed commands; the mode is acceptEdits only for allow", () => {
    expect(
      claudeSandboxSettings({ execPolicy: "confirm", denyPaths: [], workdir: "/w" }).sandbox
        .autoAllowBashIfSandboxed,
    ).toBe(false);
    expect(claudePermissionMode("allow")).toBe("acceptEdits");
    expect(claudePermissionMode("confirm")).toBe("default");
    expect(claudePermissionMode("readonly")).toBe("default");
  });
  it("never pre-allows file tools", () => {
    const s = JSON.stringify(
      claudeSandboxSettings({ execPolicy: "allow", denyPaths: [], workdir: "/w" }),
    );
    expect(s).not.toMatch(/allow"\s*:\s*\[/);
    expect(s).not.toMatch(/Write\(|Edit\(\*/);
  });
});

describe("choosing the sandbox", () => {
  const mac: SandboxAvailability = { platform: "darwin", seatbelt: true, bwrap: false };
  const linux: SandboxAvailability = { platform: "linux", seatbelt: false, bwrap: true };
  const win: SandboxAvailability = { platform: "win32", seatbelt: false, bwrap: false };
  const bare: SandboxAvailability = { platform: "linux", seatbelt: false, bwrap: false };

  it("owner-driven (not confined): nothing is added", () => {
    expect(
      chooseSandbox({ cli: "codex", confine: false, execPolicy: "allow", avail: mac }),
    ).toEqual({ kind: "none", effectiveExecPolicy: "allow" });
  });
  it("Claude uses its built-in sandbox on macOS and Linux", () => {
    expect(
      chooseSandbox({ cli: "claude", confine: true, execPolicy: "allow", avail: mac }).kind,
    ).toBe("claude-builtin");
    expect(
      chooseSandbox({ cli: "claude", confine: true, execPolicy: "readonly", avail: linux }).kind,
    ).toBe("claude-builtin");
  });
  it("Codex gets an outer sandbox: seatbelt on macOS, bwrap on Linux", () => {
    expect(
      chooseSandbox({ cli: "codex", confine: true, execPolicy: "allow", avail: mac }).kind,
    ).toBe("seatbelt");
    expect(
      chooseSandbox({ cli: "codex", confine: true, execPolicy: "allow", avail: linux }).kind,
    ).toBe("bwrap");
  });
  it("Windows or a missing binary: Claude falls back to confirm and says so; Codex is refused", () => {
    for (const avail of [win, bare]) {
      const c = chooseSandbox({ cli: "claude", confine: true, execPolicy: "allow", avail });
      expect(c).toMatchObject({ kind: "none", effectiveExecPolicy: "confirm" });
      expect(c.degraded).toMatch(/fell back to confirm/);
      expect(c.refuse).toBeUndefined();
      const x = chooseSandbox({ cli: "codex", confine: true, execPolicy: "allow", avail });
      expect(x.effectiveExecPolicy).toBe("confirm");
      expect(x.degraded).toMatch(/fell back to confirm/);
      expect(x.refuse).toMatch(/sandbox_unavailable/);
    }
  });
  it("an exec_policy of readonly or confirm is kept when a sandbox exists", () => {
    expect(
      chooseSandbox({ cli: "codex", confine: true, execPolicy: "readonly", avail: mac })
        .effectiveExecPolicy,
    ).toBe("readonly");
    expect(
      chooseSandbox({ cli: "claude", confine: true, execPolicy: "confirm", avail: mac })
        .effectiveExecPolicy,
    ).toBe("confirm");
  });
});

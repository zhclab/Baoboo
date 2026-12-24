// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAC = fs.readFileSync(path.join(here, "../install-macos.sh"), "utf8");
const SH = fs.readFileSync(path.join(here, "../../../apps/daemon/packaging/install.sh"), "utf8");
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "scratch-installer-cleanup-"));
const run = (script, env = {}) =>
  spawnSync("/bin/sh", ["-c", script], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", ...env },
  });
const LINE = 'export PATH="$HOME/.local/bin:$PATH" # added by the Baoboo installer';

function macStatDir() {
  if (process.platform === "darwin") return undefined;
  const bin = scratch();
  const stat = '#!/bin/sh\n[ "$1 $2" = "-f %Lp" ] || exit 1\nexec /usr/bin/stat -c %a "$3"\n';
  fs.writeFileSync(path.join(bin, "stat"), stat, { mode: 0o755 });
  return bin;
}

function dropLineFn() {
  const i = MAC.indexOf("drop_line() {");
  const j = MAC.indexOf("add_line()");
  return MAC.slice(i, j);
}
const dropScript = (file, grepDir) =>
  `set -eu\nsay() { echo "$*"; }\nPATH_LINE='${LINE}'\n${dropLineFn()}\n${
    grepDir ? `PATH="${grepDir}:$PATH"\n` : ""
  }drop_line '${file}'\n`;

describe("shell profile line cleanup", () => {
  it("removes only its line and keeps the owner's text, mode and a missing final newline", () => {
    const d = scratch();
    const f = path.join(d, ".zshrc");
    fs.writeFileSync(f, `alias a=b\n${LINE}\nexport X=1`, { mode: 0o640 });
    fs.chmodSync(f, 0o640);
    expect(run(dropScript(f, macStatDir())).status).toBe(0);
    expect(fs.readFileSync(f, "utf8")).toBe("alias a=b\nexport X=1\n");
    expect(fs.statSync(f).mode & 0o777).toBe(0o640);
    expect(fs.readdirSync(d)).toEqual([".zshrc"]);
  });
  it("removes the file when the line was all it held; a file without the line (no match) is untouched", () => {
    const d = scratch();
    const a = path.join(d, "a");
    const b = path.join(d, "b");
    fs.writeFileSync(a, `\n${LINE}\n`);
    fs.writeFileSync(b, "keep me\n");
    expect(run(dropScript(a)).status).toBe(0);
    expect(run(dropScript(b)).status).toBe(0);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.readFileSync(b, "utf8")).toBe("keep me\n");
  });
  it("a grep error leaves the file whole", () => {
    const d = scratch();
    const f = path.join(d, ".zshrc");
    const body = `alias a=b\n${LINE}\nexport X=1\n`;
    fs.writeFileSync(f, body);
    const bin = path.join(d, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "grep"),
      '#!/bin/sh\ncase "$1" in -qxF) exit 0;; -vxF) echo partial; exit 2;; esac\nexit 2\n',
      { mode: 0o755 },
    );
    const r = run(dropScript(f, bin));
    expect(r.status).toBe(0);
    expect(fs.readFileSync(f, "utf8")).toBe(body);
    expect(fs.readdirSync(d).sort()).toEqual([".zshrc", "bin"]);
  });
  it("a failed mode lookup (stat) leaves the profile byte-identical and says so", () => {
    const d = scratch();
    const f = path.join(d, ".zshrc");
    const body = `alias a=b\n${LINE}\nexport X=1\n`;
    fs.writeFileSync(f, body);
    const bin = path.join(d, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "stat"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = run(dropScript(f, bin));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("left as it is");
    expect(fs.readFileSync(f, "utf8")).toBe(body);
    expect(fs.readdirSync(d).sort()).toEqual([".zshrc", "bin"]);
  });
  const stubbed = (body, stubBody) => {
    const d = scratch();
    const f = path.join(d, ".bash_profile");
    fs.writeFileSync(f, body);
    const bin = path.join(d, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "grep"), `#!/bin/sh\n${stubBody}\nexec /usr/bin/grep "$@"\n`, {
      mode: 0o755,
    });
    return { d, f, r: run(dropScript(f, bin)) };
  };
  const body2 = `alias a=b\n${LINE}\nexport X=1\n`;
  it("a read error AFTER the filter step (taken as an empty result) leaves the profile byte-identical and says so", () => {
    for (const stub of [
      'case "$1" in -c) exit 1;; esac',
      'case "$1" in -q) [ "$2" = "[^[:space:]]" ] && exit 2;; esac',
      'case "$1" in -vxF) /usr/bin/grep "$@" > /dev/null; exit 1;; esac',
    ]) {
      const { d, f, r } = stubbed(body2, stub);
      expect(r.status).toBe(0);
      expect(fs.readFileSync(f, "utf8")).toBe(body2);
      expect(fs.readdirSync(d).sort()).toEqual([".bash_profile", "bin"]);
      expect(r.stdout).toContain("left as it is");
    }
  });
  it("same for a profile that held only the line: a failed check never deletes it", () => {
    const { f, r } = stubbed(
      `${LINE}\n`,
      'case "$1" in -q) [ "$2" = "[^[:space:]]" ] && exit 2;; esac',
    );
    expect(r.status).toBe(0);
    expect(fs.readFileSync(f, "utf8")).toBe(`${LINE}\n`);
    expect(r.stdout).toContain("left as it is");
  });
  it("an unreadable profile is reported and kept", () => {
    const { f, r } = stubbed(body2, 'case "$1" in -qxF) exit 2;; esac');
    expect(fs.readFileSync(f, "utf8")).toBe(body2);
    expect(r.stdout).toContain("left as it is");
  });
});

describe("installer command ownership", () => {
  const from = SH.indexOf("CUR_LINK=");
  const block = SH.slice(from, SH.indexOf("\nSETTLED=yes", from));
  const go = (setup) => {
    const d = scratch();
    const bin = path.join(d, "bin");
    const live = path.join(d, "lib/node_modules/baoboo-cli");
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(live, "bin"), { recursive: true });
    setup(bin, live);
    const script = `die() { echo "DIE $*" >&2; exit 9; }\nBIN_DIR='${bin}'; LIVE='${live}'; ROOT='${path.dirname(live)}'; PREFIX='${d}'\nLINK_TO="$LIVE/bin/baoboo.mjs"\n${block}\n`;
    const r = run(script);
    return { r, bin, live };
  };
  it("adds the link when there is none", () => {
    const { r, bin, live } = go(() => {});
    expect(r.status).toBe(0);
    expect(fs.readlinkSync(path.join(bin, "baoboo"))).toBe(path.join(live, "bin/baoboo.mjs"));
  });
  it("replaces a link into an earlier Baoboo package", () => {
    const { r, bin, live } = go((b, l) => {
      const old = path.join(path.dirname(l), ".baoboo-cli-abc", "bin");
      fs.mkdirSync(old, { recursive: true });
      fs.writeFileSync(path.join(old, "baoboo.mjs"), "");
      fs.symlinkSync(path.join(old, "baoboo.mjs"), path.join(b, "baoboo"));
    });
    expect(r.status).toBe(0);
    expect(fs.readlinkSync(path.join(bin, "baoboo"))).toBe(path.join(live, "bin/baoboo.mjs"));
  });
  it("leaves a link to someone else's baoboo-cli folder alone, even with the same ending, and says where Baoboo is", () => {
    const { r, bin, live } = go((b) => {
      const mine = path.join(path.dirname(b), "elsewhere/baoboo-cli/bin");
      fs.mkdirSync(mine, { recursive: true });
      fs.writeFileSync(path.join(mine, "baoboo.mjs"), "");
      fs.symlinkSync(path.join(mine, "baoboo.mjs"), path.join(b, "baoboo"));
    });
    expect(r.status).toBe(0);
    expect(fs.readlinkSync(path.join(bin, "baoboo"))).toContain("elsewhere/baoboo-cli");
    expect(r.stderr).toContain("Left alone");
    expect(r.stderr).toContain(live);
  });
  it("leaves the person's own wrapper file alone and says where Baoboo is", () => {
    const { r, bin, live } = go((b) =>
      fs.writeFileSync(path.join(b, "baoboo"), "#!/bin/sh\necho mine\n", { mode: 0o755 }),
    );
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(bin, "baoboo"), "utf8")).toBe("#!/bin/sh\necho mine\n");
    expect(r.stderr).toContain("Left alone");
    expect(r.stderr).toContain(live);
  });
  it("leaves the person's own link to another program alone", () => {
    const { r, bin } = go((b) => fs.symlinkSync("/usr/bin/true", path.join(b, "baoboo")));
    expect(r.status).toBe(0);
    expect(fs.readlinkSync(path.join(bin, "baoboo"))).toBe("/usr/bin/true");
  });
  it("keeps foreign launchers in both places and does not print an unverified raw command", () => {
    const d = scratch();
    const bin = path.join(d, "normal");
    const spare = path.join(d, "spare");
    const appNode = path.join(d, "fixture-node");
    const appMain = path.join(d, "fixture-main");
    fs.mkdirSync(bin);
    fs.mkdirSync(spare);
    fs.writeFileSync(appNode, "", { mode: 0o755 });
    fs.writeFileSync(appMain, "");
    const main = path.join(bin, "baoboo");
    const fallback = path.join(spare, "baoboo");
    fs.writeFileSync(main, "normal-owner", { mode: 0o755 });
    fs.writeFileSync(fallback, "spare-owner", { mode: 0o755 });
    const mark = MAC.split("\n").find((line) => line.startsWith("MARK="));
    const marked = MAC.split("\n").find((line) => line.startsWith("marked() {"));
    const start = MAC.indexOf("LAUNCHER_ADDED=no; BCMD=");
    const stop = MAC.indexOf('[ "$READY:$LAUNCHER_ADDED"', start);
    expect(start).toBeGreaterThan(0);
    expect(stop).toBeGreaterThan(start);
    const r = run(
      [
        "set -eu",
        'say() { printf "%s\\n" "$@"; }; tell() { say "$@"; }',
        "developer_requirement() { printf '%s\\n' inert-fixture; }; quoted() { printf '%s' \"$1\"; }",
        'NO_CLI=no; BIN_DIR="$TEST_BIN"; SPARE_DIR="$TEST_SPARE"; LAUNCHER="$BIN_DIR/baoboo"; APP_DIR="$TEST_HOME"; APP=Fixture.app',
        'APP_NODE="$TEST_NODE"; APP_MAIN="$TEST_MAIN"',
        mark,
        marked,
        MAC.slice(start, stop),
        'test "$LAUNCHER_ADDED" = no && test -z "$BCMD"',
      ].join("\n"),
      {
        TEST_BIN: bin,
        TEST_SPARE: spare,
        TEST_HOME: d,
        TEST_NODE: appNode,
        TEST_MAIN: appMain,
      },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/is not Baoboo's either/);
    expect(r.stdout).not.toContain(appNode);
    expect(fs.readdirSync(bin)).toEqual(["baoboo"]);
    expect(fs.readdirSync(spare)).toEqual(["baoboo"]);
    expect(fs.readFileSync(main, "utf8")).toBe("normal-owner");
    expect(fs.readFileSync(fallback, "utf8")).toBe("spare-owner");
  });
  it("the Mac installer calls a launcher its own only when line 2 is exactly the marker (a file that mentions it is not)", () => {
    const line = MAC.split("\n").find((l) => l.startsWith("marked() {"));
    const markLine = MAC.split("\n").find((l) => l.startsWith("MARK="));
    expect(line && markLine).toBeTruthy();
    const d = scratch();
    const ours = path.join(d, "ours");
    const mention = path.join(d, "mention");
    const link = path.join(d, "link");
    fs.writeFileSync(
      ours,
      "#!/bin/sh\n# Baoboo launcher, written by install-macos.sh\nexec true\n",
    );
    fs.writeFileSync(
      mention,
      "#!/bin/sh\necho mine\n# Baoboo launcher, written by install-macos.sh\n",
    );
    fs.symlinkSync(ours, link);
    const script = `${markLine}\n${line}\nfor f in '${ours}' '${mention}' '${link}' '${d}/none'; do if marked "$f"; then echo "yes"; else echo "no"; fi; done`;
    const r = run(script);
    expect(r.stdout.trim().split("\n")).toEqual(["yes", "no", "no", "no"]);
    expect(MAC).not.toMatch(/grep -qF "\$MARK"/);
  });
});

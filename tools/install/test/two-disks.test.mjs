// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  journal,
  leftovers,
  read,
  record,
  standInApp,
  startReleases,
  trash,
  versionOf,
} from "./harness.mjs";

vi.setConfig({ testTimeout: 900_000, hookTimeout: 120_000 });

describe.skipIf(process.platform !== "darwin")("the app and the home folder on two disks", () => {
  let rig;
  let bin;
  const mounted = [];
  const hdiutil = (...args) => {
    const r = spawnSync("/usr/bin/hdiutil", args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`hdiutil ${args[0]}: ${r.stderr}`);
  };
  const attach = (at, image) =>
    hdiutil("attach", "-quiet", "-nobrowse", "-noautoopen", "-mountpoint", at, image);
  function disk(at) {
    const image = path.join(rig.root, `disk-${mounted.length}.dmg`);
    hdiutil("create", "-quiet", "-size", "40m", "-fs", "APFS", "-volname", "baoboo-test", image);
    fs.mkdirSync(at, { recursive: true });
    attach(at, image);
    mounted.push(at);
    expect(fs.statSync(at).dev, "a second file system").not.toBe(fs.statSync(rig.root).dev);
    return at;
  }
  beforeAll(async () => {
    rig = await startReleases();
    bin = path.join(rig.root, "bin");
    fs.mkdirSync(bin);
    for (const tool of ["mv", "sync", "cp"])
      fs.writeFileSync(
        path.join(bin, tool),
        `#!/bin/sh
echo "${tool} $*" >> "$HOME/steps"; n="$(($(wc -l < "$HOME/steps")))"
[ "$KILL_AT" != "before $n" ] || { kill -9 "$PPID"; exit 1; }
case "$1" in */Baoboo.app/Contents) [ -z "$WONT_MOVE" ] || [ "\${1#*/.baoboo-install.}" = "$1" ] || exit 1 ;; esac
rc=0; PATH=/bin:/usr/sbin ${tool} "$@" || rc=$?
[ "$KILL_AT" != "after $n" ] || kill -9 "$PPID"
exit "$rc"
`,
        { mode: 0o755 },
      );
    disk(path.join(rig.root, "drive"));
  });
  afterAll(() => {
    for (const at of mounted) hdiutil("detach", "-quiet", "-force", at);
    rig?.stop();
  });

  let n = 0;
  const LAYOUTS = {
    "the app on an external drive": () => {
      const home = rig.newHome();
      return { home, apps: path.join(rig.root, "drive", `apps-${++n}`), own: false };
    },
    "the home folder on an external drive": () => {
      const home = path.join(rig.root, "drive", `home-${++n}`);
      fs.mkdirSync(path.join(home, ".baoboo"), { recursive: true });
      fs.writeFileSync(path.join(home, ".baoboo/keys"), "the owner's data\n");
      return { home, apps: path.join(rig.root, `apps-${n}`), own: false };
    },
    "the person's own Applications folder is a drive": () => {
      const home = rig.newHome();
      return { home, apps: disk(path.join(home, "Applications")), own: true };
    },
  };
  function start(layout) {
    const m = LAYOUTS[layout]();
    m.app = path.join(m.apps, "Baoboo.app");
    m.run = (env = {}) =>
      rig.run(m.home, [], {
        bin,
        env: { ...(m.own ? {} : { BAOBOO_SHARED_APPS: m.apps }), ...env },
      });
    if (m.own) {
      rig.publish(rig.releases.old);
      const r = m.run();
      expect(r.code, r.out).toBe(0);
    } else standInApp(m.apps, "1.2.3");
    fs.writeFileSync(path.join(m.app, "Contents/mine"), "the old copy\n");
    fs.rmSync(path.join(m.home, "steps"), { force: true });
    rig.publish(rig.releases.next);
    expect(fs.statSync(m.home).dev).not.toBe(fs.statSync(m.apps).dev);
    return m;
  }
  const steps = (m) => read(path.join(m.home, "steps")).trim().split("\n").filter(Boolean);
  const stages = (m) => [
    ...leftovers(m.home),
    ...fs.readdirSync(m.apps).filter((f) => f.startsWith(".baoboo-install.")),
  ];
  const oldOnes = (m) => trash(m.home).filter((t) => fs.existsSync(path.join(t, "Contents/mine")));
  function updated(m, what) {
    expect(versionOf(m.app), what).toBe("1.3.0");
    expect(fs.existsSync(path.join(m.app, "Contents/mine")), what).toBe(false);
    expect(read(record(m.home)), what).toContain(`app=${m.app}\nversion=1.3.0\n`);
    expect(fs.existsSync(journal(m.home)), what).toBe(false);
    expect(stages(m), what).toEqual([]);
    expect(read(path.join(m.home, ".baoboo/keys")), what).toBe("the owner's data\n");
  }

  it.each(Object.keys(LAYOUTS))(
    "%s: the update works, the previous app is whole in the Trash and named",
    (layout) => {
      const m = start(layout);
      const r = m.run();
      expect(r.code, r.out).toBe(0);
      updated(m, r.out);
      const [old, ...more] = oldOnes(m);
      expect(more).toEqual([]);
      expect(r.out).toContain(`Your previous Baoboo app is in the Trash: ${old}.`);
      expect(versionOf(old)).toBe("1.2.3");
      expect(fs.statSync(path.join(old, "Contents/MacOS/baoboo-node")).mode & 0o777).toBe(0o755);
      const moves = steps(m).filter((s) => s.startsWith("mv ") && s.endsWith(m.app));
      const inside = steps(m).filter((s) => s.startsWith("mv ") && s.endsWith(`${m.app}/Contents`));
      expect(moves.length + inside.length).toBe(1);
      expect([...moves, ...inside][0]).toContain(`mv ${m.apps}/.baoboo-install.`);
    },
  );

  it("the app on an external drive: killed at any step, the same command finishes it", () => {
    const layout = "the app on an external drive";
    const whole = start(layout);
    whole.run();
    const count = steps(whole).length;
    expect(steps(whole).some((s) => s.startsWith("cp "))).toBe(true);
    for (let i = 1; i <= count; i++)
      for (const side of ["before", "after"]) {
        const m = start(layout);
        const k = m.run({ KILL_AT: `${side} ${i}` });
        const what = `${side} step ${i} (${steps(m).at(-1)})`;
        expect(k.signal, `${what}\n${k.out}`).toBe("SIGKILL");
        const r = m.run();
        expect(r.code, `${what}\n${r.out}`).toBe(0);
        updated(m, `${what}\n${r.out}`);
        expect(oldOnes(m).length, `${what}\n${r.out}`).toBeGreaterThan(0);
      }
  });

  it("the person's own Applications folder is a drive, taken out after a cut: the plan stays until the drive is back", () => {
    const layout = "the person's own Applications folder is a drive";
    const probe = start(layout);
    probe.run();
    const i = steps(probe).findIndex((s) => /^mv .*\/previous\.app$/.test(s)) + 1;
    expect(i).toBeGreaterThan(0);
    const m = start(layout);
    const image = path.join(rig.root, `disk-${mounted.indexOf(m.apps)}.dmg`);
    expect(m.run({ KILL_AT: `after ${i}` }).signal).toBe("SIGKILL");
    const plan = read(journal(m.home));
    const none = path.join(rig.root, "no-release");
    fs.mkdirSync(none);
    rig.publish(none);
    hdiutil("detach", "-quiet", "-force", m.apps);
    fs.mkdirSync(m.apps, { recursive: true });
    let away;
    try {
      away = m.run();
    } finally {
      attach(m.apps, image);
    }
    expect(away.code, away.out).toBe(1);
    expect(away.out).toContain(`Baoboo couldn't check whether ${m.app} is still here.`);
    expect(read(journal(m.home))).toBe(plan);
    const back = m.run();
    expect(back.out).toContain(`Your previous app is back at ${m.app}.`);
    expect(versionOf(m.app)).toBe("1.2.3");
    rig.publish(rig.releases.next);
    const r = m.run();
    expect(r.code, r.out).toBe(0);
    updated(m, r.out);
    const gone = rig.run(m.home, ["--uninstall"], { bin });
    expect(gone.out).toContain(`Removed ${m.app}`);
    expect(fs.existsSync(m.app)).toBe(false);
  });

  it.each(["the app on an external drive", "the home folder on an external drive"])(
    "%s: a Trash that can't be used keeps the previous app beside the app, named",
    (layout) => {
      const m = start(layout);
      fs.writeFileSync(path.join(m.home, ".Trash"), "not a folder\n");
      const r = m.run();
      expect(r.code, r.out).toBe(0);
      expect(versionOf(m.app)).toBe("1.3.0");
      const [stage] = stages(m);
      const kept = path.join(m.apps, stage, "previous");
      expect(read(path.join(kept, "mine"))).toBe("the old copy\n");
      expect(r.out).toContain(`Baoboo kept your previous app files at ${kept}.`);
    },
  );

  it("the app on an external drive: the copy to the Trash fails half-way: nothing half in the Trash, the original stays, named", () => {
    const m = start("the app on an external drive");
    const broken = path.join(rig.root, "broken-cp");
    fs.mkdirSync(broken);
    fs.writeFileSync(
      path.join(broken, "cp"),
      `#!/bin/sh\nfor to; do :; done\nmkdir -p "$to/MacOS"\nexit 1\n`,
      { mode: 0o755 },
    );
    const r = rig.run(m.home, [], { bin: broken, env: { BAOBOO_SHARED_APPS: m.apps } });
    expect(r.code, r.out).toBe(0);
    expect(trash(m.home)).toEqual([]);
    const kept = path.join(m.apps, stages(m)[0], "previous");
    expect(read(path.join(kept, "mine"))).toBe("the old copy\n");
    expect(r.out).toContain(`Baoboo kept your previous app files at ${kept}.`);
  });

  it("a shared folder that takes nothing new: the home folder is used on the same disk; on another disk it says what to do", () => {
    const shut = (m, r) => (fs.chmodSync(m.apps, 0o755), r);
    const near = { home: rig.newHome() };
    near.apps = path.join(near.home, "shared-apps");
    const far = start("the app on an external drive");
    standInApp(near.apps, "1.2.3");
    fs.writeFileSync(path.join(near.apps, "Baoboo.app/Contents/mine"), "the old copy\n");
    fs.chmodSync(near.apps, 0o555);
    near.app = path.join(near.apps, "Baoboo.app");
    const a = shut(near, rig.run(near.home));
    expect(a.code, a.out).toBe(0);
    updated(near, a.out);
    expect(oldOnes(near).length, a.out).toBe(1);
    fs.chmodSync(far.apps, 0o555);
    const b = shut(far, far.run());
    expect(b.code, b.out).toBe(1);
    expect(b.out).toContain(
      `could not prepare the app in ${far.apps}. Nothing was changed. Check that you can write to that folder and that its disk has free space, then paste the command again. Or drag Baoboo to the Trash first`,
    );
    expect(read(path.join(far.app, "Contents/mine"))).toBe("the old copy\n");
    expect(stages(far)).toEqual([]);
    expect(fs.existsSync(journal(far.home))).toBe(false);
  });

  it("the app on an external drive: the new app won't move in: the previous one is back, nothing left behind", () => {
    const m = start("the app on an external drive");
    const r = m.run({ WONT_MOVE: "1" });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(`Your previous app is back at ${m.app}.`);
    expect(read(path.join(m.app, "Contents/mine"))).toBe("the old copy\n");
    expect(stages(m)).toEqual([]);
  });
});

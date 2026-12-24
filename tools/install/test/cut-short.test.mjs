// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  STAGE_PLACES,
  appAt,
  journal,
  leftovers,
  nodeLog,
  read,
  record,
  standInApp,
  startReleases,
  trash,
  versionOf,
} from "./harness.mjs";

vi.setConfig({ testTimeout: 900_000, hookTimeout: 120_000 });
const STAGED = ".made-by-baoboo-install";

const CASES = {
  "first install": { place: "own", from: null },
  "update in ~/Applications": { place: "own", from: "1.2.3" },
  "update in the shared Applications folder": { place: "shared", from: "1.2.3" },
};

describe.skipIf(process.platform !== "darwin")("a swap that was cut short (op-032-trust)", () => {
  let rig;
  let bin;
  beforeAll(async () => {
    rig = await startReleases();
    bin = path.join(rig.root, "bin");
    fs.mkdirSync(bin);
    for (const tool of ["mv", "sync"])
      fs.writeFileSync(
        path.join(bin, tool),
        `#!/bin/sh
echo "${tool} $*" >> "$HOME/steps"; n="$(($(wc -l < "$HOME/steps")))"
[ "$KILL_AT" != "before $n" ] || { kill -9 "$PPID"; exit 1; }
rc=0; PATH=/bin:/usr/sbin ${tool} "$@" || rc=$?
[ "$KILL_AT" != "after $n" ] || kill -9 "$PPID"
exit "$rc"
`,
        { mode: 0o755 },
      );
  });
  afterAll(() => rig?.stop());

  function start({ place, from }) {
    const home = rig.newHome();
    if (from && place === "own") {
      rig.publish(rig.releases.old);
      const r = rig.run(home);
      expect(r.code, r.out).toBe(0);
    } else if (from) standInApp(path.join(home, "shared-apps"), from);
    if (from) fs.writeFileSync(path.join(appAt(home, place), "Contents/mine"), "the old copy\n");
    rig.publish(rig.releases.next);
    return home;
  }
  const cut = (home, at) => rig.run(home, [], { bin, env: { KILL_AT: at } });
  const steps = (home) => read(path.join(home, "steps")).trim().split("\n").filter(Boolean);
  function allSteps(c) {
    const home = start(c);
    const r = cut(home, "never");
    expect(r.code, r.out).toBe(0);
    healthy(home, c, "undisturbed");
    const n = steps(home).length;
    expect(n, "the wrappers see the installer's moves").toBeGreaterThan(2);
    return n;
  }
  function healthy(home, { place, from }, what) {
    const app = appAt(home, place);
    expect(versionOf(app), what).toBe("1.3.0");
    expect(fs.existsSync(path.join(app, "Contents/MacOS/baoboo-node")), what).toBe(true);
    expect(fs.existsSync(path.join(app, "Contents/mine")), what).toBe(false);
    expect(read(record(home)), what).toContain(`app=${app}\nversion=1.3.0\n`);
    expect(fs.existsSync(journal(home)), `${what}: the plan is gone`).toBe(false);
    expect(leftovers(home), `${what}: nothing half-made is left`).toEqual([]);
    const old = trash(home).filter((t) => fs.existsSync(path.join(t, "Contents/mine")));
    expect(old.length, `${what}: the old copy is in the Trash once`).toBe(from ? 1 : 0);
    expect(read(path.join(home, ".baoboo/keys")), what).toBe("the owner's data\n");
  }

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: killed at any step, the same command finishes it`, () => {
      const n = allSteps(c);
      for (let i = 1; i <= n; i++)
        for (const side of ["before", "after"]) {
          const home = start(c);
          const k = cut(home, `${side} ${i}`);
          const what = `${side} step ${i} (${steps(home).at(-1)})`;
          expect(k.signal, `${what}: killed\n${k.out}`).toBe("SIGKILL");
          const r = rig.run(home);
          expect(r.code, `${what}\n${r.out}`).toBe(0);
          healthy(home, c, `${what}\n${r.out}`);
        }
    });

    it(`${name}: killed at any step, --uninstall --delete-keys still works`, () => {
      const n = allSteps(c);
      for (let i = 1; i <= n; i++) {
        const home = start(c);
        cut(home, `after ${i}`);
        const what = `after step ${i} (${steps(home).at(-1)})`;
        const placed = fs.existsSync(path.join(appAt(home, c.place), "Contents"));
        const planned = fs.existsSync(journal(home));
        fs.writeFileSync(path.join(home, "answer-yes"), "");
        const r = rig.run(home, ["--uninstall", "--delete-keys"]);
        if (!planned && !fs.existsSync(record(home)) && r.code !== 0) {
          expect(r.out, what).toContain("The removal record is missing.");
          expect(placed && c.place === "own", what).toBe(false);
          continue;
        }
        if (!c.from && !placed) {
          expect(r.out, what).toContain("The removal record is missing.");
          continue;
        }
        if (c.place === "shared" && r.code !== 0) {
          expect(r.out, what).toContain("The removal record is missing.");
          expect(versionOf(appAt(home, "shared")), what).toBe("1.2.3");
          expect(leftovers(home), what).toEqual([]);
          continue;
        }
        expect(r.code, `${what}\n${r.out}`).toBe(0);
        expect(fs.existsSync(path.join(home, ".baoboo")), what).toBe(false);
        expect(fs.existsSync(appAt(home, "own")), what).toBe(false);
        expect(leftovers(home), `${what}\n${r.out}`).toEqual([]);
      }
    });
  }

  function placedThenKilled(c) {
    const probe = start(c);
    cut(probe, "never");
    const target =
      c.place === "own" ? "/Applications/Baoboo.app" : "/shared-apps/Baoboo.app/Contents";
    const i = steps(probe).findIndex((s) => s.startsWith("mv ") && s.endsWith(target)) + 1;
    expect(i).toBeGreaterThan(0);
    const home = start(c);
    cut(home, `after ${i}`);
    expect(versionOf(appAt(home, c.place))).toBe("1.3.0");
    expect(fs.existsSync(journal(home))).toBe(true);
    return home;
  }
  for (const [name, c] of Object.entries(CASES))
    it(`${name}: a new app only half written to disk never runs; the old one comes back and the update is done again`, () => {
      const home = placedThenKilled(c);
      const app = appAt(home, c.place);
      fs.rmSync(path.join(app, "Contents/_CodeSignature"), { recursive: true });
      fs.writeFileSync(
        path.join(app, "Contents/MacOS/baoboo-node"),
        '#!/bin/sh\n: > "$HOME/damaged-ran"\n',
        { mode: 0o755 },
      );
      const r = rig.run(home);
      expect(r.code, r.out).toBe(0);
      if (c.from)
        expect(r.out).toContain(
          `The last update was cut short. Your previous app is back at ${app}.`,
        );
      expect(fs.existsSync(path.join(home, "damaged-ran"))).toBe(false);
      healthy(home, c, r.out);
    });

  const CANT_START = "This Mac couldn't start the new Baoboo.";
  const STOP_IF_BLOCKED = "If macOS says it blocked Baoboo, stop.";
  const wontStart = (home) => fs.writeFileSync(path.join(home, "wont-start"), "");
  for (const [name, c] of Object.entries(CASES))
    for (const damaged of [false, true])
      it(`${name}: cut short, then ${damaged ? "put back" : "finished"}, and the new app does not start: it does not say nothing was changed`, () => {
        const home = placedThenKilled(c);
        const app = appAt(home, c.place);
        if (damaged) fs.rmSync(path.join(app, "Contents/_CodeSignature"), { recursive: true });
        else rig.publish(rig.releases.later);
        wontStart(home);
        const r = rig.run(home);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(
          `${CANT_START} The new update was not installed. ${STOP_IF_BLOCKED}`,
        );
        expect(r.out).not.toContain("Nothing was changed");
        if (damaged && c.from) {
          expect(r.out).toContain(
            `The last update was cut short. Your previous app is back at ${app}.`,
          );
          expect(versionOf(app)).toBe("1.2.3");
        }
        if (!damaged) expect(versionOf(app)).toBe("1.3.0");
        rig.publish(rig.releases.next);
        fs.rmSync(path.join(home, "wont-start"));
        const again = rig.run(home);
        expect(again.code, again.out).toBe(0);
        healthy(home, c, again.out);
      });

  it("nothing was cut short and the new app does not start: nothing was changed, whatever the environment holds", () => {
    const c = CASES["update in ~/Applications"];
    const home = start(c);
    wontStart(home);
    const r = rig.run(home, [], { env: { NOT_DONE: "Something else" } });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain(`${CANT_START} Nothing was changed. ${STOP_IF_BLOCKED}`);
    expect(versionOf(appAt(home, c.place))).toBe("1.2.3");
  });

  const slow = (home, n) => fs.writeFileSync(path.join(home, "codesign-slow"), `${n}\n`);
  const answer = (home, line) => fs.writeFileSync(path.join(home, "ready-answer"), line);
  const READY = `printf '%s\\n' "baoboo-readiness-v1 0 ready $V -"; exit 0\n`;
  const NOT_READY = `printf '%s\\n' "baoboo-readiness-v1 4 socket_failed - -"; exit 4\n`;
  const NO_VERDICT = /damaged|finished it|does not match|Previous app is back/i;
  const held = (home) =>
    STAGE_PLACES.flatMap((d) =>
      leftovers(home).flatMap((n) => [
        path.join(home, d, n, "previous"),
        path.join(home, d, n, "previous.app/Contents"),
      ]),
    ).filter((f) => fs.existsSync(path.join(f, "mine")));
  const nodeOf = (app) => fs.statSync(path.join(app, "Contents")).ino;

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: one check that runs out of time during recovery removes nothing, and the same run finishes`, () => {
      const home = placedThenKilled(c);
      const app = appAt(home, c.place);
      const ino = nodeOf(app);
      slow(home, 1);
      const r = rig.run(home);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(
        "doesn't know yet whether it is complete. Nothing was removed. If this command stops early, run it again in a minute.",
      );
      expect(r.out).not.toMatch(NO_VERDICT);
      expect(nodeOf(app), "the same app is still there").toBe(ino);
      healthy(home, c, r.out);
    });

    it(`${name}: checks that keep running out of time change nothing; the same command later finishes it`, () => {
      const home = placedThenKilled(c);
      const app = appAt(home, c.place);
      const ino = nodeOf(app);
      const plan = read(journal(home));
      slow(home, "always");
      const r = rig.run(home);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(
        `This Mac didn't finish checking the Baoboo app at ${app} in time. It was left in place. Wait a minute, then run the same command again.`,
      );
      expect(r.out).not.toMatch(NO_VERDICT);
      expect(nodeOf(app)).toBe(ino);
      expect(read(journal(home))).toBe(plan);
      expect(held(home).length).toBe(c.from ? 1 : 0);
      expect(trash(home)).toEqual([]);
      slow(home, 0);
      const again = rig.run(home);
      expect(again.code, again.out).toBe(0);
      healthy(home, c, again.out);
    });

    it(`${name}: a removal whose checks run out of time does not call the app damaged`, () => {
      const home = placedThenKilled(c);
      slow(home, "always");
      const r = rig.run(home, ["--uninstall"]);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain("in time");
      expect(r.out).not.toMatch(NO_VERDICT);
      expect(versionOf(appAt(home, c.place))).toBe("1.3.0");
      expect(held(home).length).toBe(c.from ? 1 : 0);
      slow(home, 0);
      const again = rig.run(home, ["--uninstall"]);
      expect(again.code, again.out).toBe(0);
      expect(leftovers(home), again.out).toEqual([]);
      expect(fs.existsSync(journal(home))).toBe(false);
    });
  }

  for (const [name, c] of Object.entries(CASES).filter(([, x]) => x.from)) {
    it(`${name}: recovery keeps the previous app and the plan until the new one answers`, () => {
      const home = placedThenKilled(c);
      answer(home, NOT_READY);
      for (const run of ["first", "second"]) {
        const r = rig.run(home);
        expect(r.code, r.out).toBe(0);
        expect(r.out, run).toContain("Baoboo kept the previous app files at ");
        expect(r.out, run).not.toMatch(NO_VERDICT);
        expect(held(home).length, run).toBe(1);
        expect(fs.existsSync(journal(home)), run).toBe(true);
        expect(trash(home), run).toEqual([]);
      }
      answer(home, READY);
      const r = rig.run(home);
      expect(r.code, r.out).toBe(0);
      healthy(home, c, r.out);
    });

    it(`${name}: a newer release after an update that never answered keeps the app that worked`, () => {
      const home = placedThenKilled(c);
      answer(home, NOT_READY);
      rig.publish(rig.releases.later);
      const r = rig.run(home);
      expect(r.code, r.out).toBe(0);
      expect(versionOf(appAt(home, c.place)), r.out).toBe("1.4.0");
      expect(held(home).length, r.out).toBe(1);
      expect(trash(home)).toEqual([]);
      answer(home, READY);
      const again = rig.run(home);
      expect(again.code, again.out).toBe(0);
      expect(trash(home).filter((t) => fs.existsSync(path.join(t, "Contents/mine"))).length).toBe(
        1,
      );
      expect(leftovers(home), again.out).toEqual([]);
      expect(fs.existsSync(journal(home))).toBe(false);
    });
  }

  function killedBetween(c) {
    const probe = start(c);
    cut(probe, "never");
    const i = steps(probe).findIndex((s) => /^mv .*\/previous(\.app)?$/.test(s)) + 1;
    expect(i).toBeGreaterThan(0);
    const home = start(c);
    cut(home, `after ${i}`);
    expect(held(home).length).toBe(1);
    return home;
  }
  const noDownload = () => {
    const none = path.join(rig.root, "no-release");
    fs.mkdirSync(none, { recursive: true });
    rig.publish(none);
  };
  for (const [name, c] of Object.entries(CASES).filter(([, x]) => x.from))
    for (const args of [[], ["--uninstall"]])
      it(`${name}: the folder is away when the command${args.length ? " to remove it" : ""} runs: the plan stays, and with the folder back the old app returns`, () => {
        const home = killedBetween(c);
        const app = appAt(home, c.place);
        const folder = path.dirname(app);
        const plan = read(journal(home));
        noDownload();
        fs.renameSync(folder, `${folder}-away`);
        for (const place of ["missing", "a link"]) {
          if (place === "a link") fs.symlinkSync(`${folder}-away`, folder);
          const r = rig.run(home, args);
          expect(r.code, r.out).toBe(1);
          expect(r.out, place).toContain(
            `Baoboo couldn't check whether ${app} is still here. Check that you can open the folder it is in. Then run the same command again.`,
          );
          expect(read(journal(home)), place).toBe(plan);
        }
        fs.unlinkSync(folder);
        fs.renameSync(`${folder}-away`, folder);
        const back = rig.run(home);
        expect(back.code, "there is still no download").not.toBe(0);
        expect(back.out).toContain(
          `The last update was cut short. Your previous app is back at ${app}.`,
        );
        expect(versionOf(app)).toBe("1.2.3");
        expect(fs.existsSync(path.join(app, "Contents/mine"))).toBe(true);
        expect(fs.existsSync(journal(home))).toBe(false);
        rig.publish(rig.releases.next);
        const again = rig.run(home);
        expect(again.code, again.out).toBe(0);
        healthy(home, c, again.out);
      });

  it("the person deleted their Applications folder after the cut: with a new one in its place the same command installs", () => {
    const c = CASES["update in ~/Applications"];
    const home = killedBetween(c);
    fs.rmSync(path.join(home, "Applications"), { recursive: true });
    expect(rig.run(home).code).toBe(1);
    fs.mkdirSync(path.join(home, "Applications"));
    const r = rig.run(home);
    expect(r.code, r.out).toBe(0);
    healthy(home, { place: "own", from: null }, r.out);
  });

  it("update in ~/Applications: put back or finished after a cut, --uninstall still removes the app", () => {
    const c = CASES["update in ~/Applications"];
    for (const make of [killedBetween, placedThenKilled]) {
      const home = make(c);
      const r = rig.run(home, ["--uninstall"]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(`Removed ${appAt(home, "own")}`);
      expect(fs.existsSync(appAt(home, "own"))).toBe(false);
    }
  });

  const NOTHING = /nothing was (changed|installed|replaced)|not changed/i;
  const FAILS = {
    "the staging folder cannot be made": [
      "mktemp",
      ".baoboo-install.X",
      "Baoboo install: could not prepare the app in",
      "changed",
    ],
    "the app cannot be unpacked": [
      "tar",
      "-xzf",
      "Baoboo install: could not unpack the app.",
      "installed",
    ],
    "the app archive cannot be read": [
      "tar",
      "-tzf",
      "This download didn't pass Baoboo's safety check.",
      "installed",
    ],
    "the download fails": ["curl", "app.tar.gz", "Baoboo couldn't download the app.", "installed"],
  };
  for (const [what, [tool, word, says, word2]] of Object.entries(FAILS))
    it(`${what}: after a repair it says the new update was not installed; without one, that nothing was ${word2}`, () => {
      const c = CASES["update in ~/Applications"];
      const failing = path.join(rig.root, `fails-${what.replaceAll(" ", "-")}`);
      fs.mkdirSync(failing);
      fs.writeFileSync(
        path.join(failing, tool),
        `#!/bin/sh\ncase "$*" in *${word}*) exit 22 ;; esac\nPATH=/usr/bin:/bin; exec ${tool} "$@"\n`,
        { mode: 0o755 },
      );
      for (const make of [killedBetween, placedThenKilled, start]) {
        const home = make(c);
        if (make === placedThenKilled) rig.publish(rig.releases.later);
        const r = rig.run(home, [], { bin: failing });
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(says);
        if (make === start) {
          expect(r.out).toContain(`Nothing was ${word2}.`);
          expect(r.out).not.toContain("The new update was not installed");
        } else {
          expect(r.out).toMatch(/The last update (was cut short|wasn't finished)\./);
          expect(r.out).toContain("The new update was not installed.");
          expect(r.out).not.toMatch(NOTHING);
        }
        expect(versionOf(appAt(home, "own"))).toBe(make === placedThenKilled ? "1.3.0" : "1.2.3");
      }
    });

  it("no line after the repair says by itself that nothing was changed, installed or replaced", () => {
    const script = read(path.join(import.meta.dirname, "../install-macos.sh"));
    const after = script.split("finish_swap; sweep; find_app");
    expect(after.length).toBe(2);
    expect(after[1]).toContain("$(nothing installed)");
    expect(after[1]).not.toMatch(NOTHING);
  });

  it("a half-made copy left behind is cleared; one that holds a previous app, has no marker, or is a link, stays", () => {
    const home = start(CASES["update in ~/Applications"]);
    const apps = path.join(home, "Applications");
    const elsewhere = path.join(home, "Documents");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "letter"), "mine\n");
    const shared = path.join(home, "shared-apps");
    for (const d of [
      `${home}/.baoboo-install.aaaaaa`,
      `${apps}/.baoboo-install.bbbbbb`,
      `${shared}/.baoboo-install.hhhhhh`,
    ]) {
      fs.mkdirSync(path.join(d, "Baoboo.app/Contents"), { recursive: true });
      fs.writeFileSync(path.join(d, STAGED), "");
    }
    fs.mkdirSync(path.join(home, ".baoboo-install.ffffff/photos"), { recursive: true });
    fs.mkdirSync(path.join(apps, ".baoboo-install.gggggg"));
    fs.symlinkSync(
      path.join(elsewhere, "letter"),
      path.join(apps, ".baoboo-install.gggggg", STAGED),
    );
    fs.mkdirSync(path.join(home, ".baoboo-install.cccccc/previous"), { recursive: true });
    fs.mkdirSync(path.join(apps, ".baoboo-install.dddddd/previous.app"), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(apps, ".baoboo-install.eeeeee"));
    fs.mkdirSync(path.join(shared, ".baoboo-install.iiiiii/previous"), { recursive: true });
    const r = rig.run(home);
    expect(r.code, r.out).toBe(0);
    expect(leftovers(home).sort()).toEqual([
      ".baoboo-install.cccccc",
      ".baoboo-install.dddddd",
      ".baoboo-install.eeeeee",
      ".baoboo-install.ffffff",
      ".baoboo-install.gggggg",
      ".baoboo-install.iiiiii",
    ]);
    expect(fs.existsSync(path.join(home, ".baoboo-install.ffffff/photos"))).toBe(true);
    expect(read(path.join(elsewhere, "letter"))).toBe("mine\n");
  });

  it("a plan that names another folder moves and removes nothing", () => {
    const home = start(CASES["update in ~/Applications"]);
    const other = path.join(home, "Documents");
    fs.mkdirSync(path.join(other, "previous.app"), { recursive: true });
    const app = appAt(home, "own");
    for (const stage of [other, `${home}/Applications/.baoboo-install.a/../../Documents`]) {
      fs.writeFileSync(journal(home), `app=${app}\nstage=${stage}\nold=1\nnew=2\n`);
      const r = rig.run(home);
      expect(r.code, r.out).toBe(0);
      expect(fs.existsSync(path.join(other, "previous.app"))).toBe(true);
      expect(fs.existsSync(journal(home))).toBe(false);
    }
    expect(nodeLog(home)).toContain("1.3.0|");
  });
});

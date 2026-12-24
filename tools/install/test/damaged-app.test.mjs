// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PLACES,
  appAt,
  nodeLog,
  read,
  record,
  standInApp,
  startReleases,
  trash,
  versionOf,
} from "./harness.mjs";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

function damage(app) {
  fs.writeFileSync(
    path.join(app, "Contents/MacOS/baoboo-node"),
    '#!/bin/sh\n: > "$HOME/damaged-ran"\nexit 0\n',
    { mode: 0o755 },
  );
  fs.rmSync(path.join(app, "Contents/_CodeSignature"), { recursive: true });
}

describe.skipIf(process.platform !== "darwin")("a damaged installed app (op-032-trust)", () => {
  let rig;
  beforeAll(async () => {
    rig = await startReleases();
  });
  afterAll(() => rig?.stop());

  function damagedHome(place) {
    const home = rig.newHome();
    rig.publish(rig.releases.old);
    if (place === "shared") standInApp(path.join(home, "shared-apps"), "1.0.0");
    const r = rig.run(home);
    expect(r.code, r.out).toBe(0);
    expect(versionOf(appAt(home, place))).toBe("1.2.3");
    for (const t of trash(home)) fs.rmSync(t, { recursive: true });
    damage(appAt(home, place));
    fs.rmSync(path.join(home, "app-node.log"), { force: true });
    return home;
  }
  const neverRan = (home) => {
    expect(fs.existsSync(path.join(home, "damaged-ran")), "the damaged program ran").toBe(false);
    expect(nodeLog(home)).not.toContain(path.join(home, "Applications"));
    expect(nodeLog(home)).not.toContain(path.join(home, "shared-apps"));
  };
  const data = (home) => read(path.join(home, ".baoboo/keys"));

  for (const place of Object.keys(PLACES)) {
    it(`${place}: --uninstall --delete-keys erases the data with a fresh, checked copy`, () => {
      const home = damagedHome(place);
      fs.writeFileSync(path.join(home, "answer-yes"), "");
      const r = rig.run(home, ["--uninstall", "--delete-keys"]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("is damaged, so this command won't run it.");
      neverRan(home);
      expect(nodeLog(home)).toMatch(
        /^1\.2\.3\|\S*baoboo-install\.\S+ \S+ uninstall --delete-keys$/m,
      );
      expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
      expect(fs.existsSync(record(home))).toBe(false);
      expect(fs.existsSync(path.join(home, ".local/bin/baoboo"))).toBe(false);
      expect(fs.existsSync(appAt(home, place))).toBe(place === "shared");
      if (place === "shared") expect(r.out).toContain(`Left alone: ${appAt(home, place)}`);
    });

    it(`${place}: the program still asks; without a yes nothing is erased or removed`, () => {
      const home = damagedHome(place);
      const r = rig.run(home, ["--uninstall", "--delete-keys"]);
      expect(r.code, r.out).toBe(1);
      neverRan(home);
      expect(nodeLog(home)).toMatch(/ uninstall --delete-keys$/m);
      expect(data(home)).toBe("the owner's data\n");
      expect(fs.existsSync(record(home))).toBe(true);
      expect(fs.existsSync(appAt(home, place))).toBe(true);
    });

    it(`${place}: a plain --uninstall keeps the data`, () => {
      const home = damagedHome(place);
      const r = rig.run(home, ["--uninstall"]);
      expect(r.code, r.out).toBe(0);
      neverRan(home);
      expect(data(home)).toBe("the owner's data\n");
      expect(fs.existsSync(appAt(home, place))).toBe(place === "shared");
    });

    it(`${place}: installing again says what to do, and doing it works`, () => {
      const home = damagedHome(place);
      const no = rig.run(home);
      expect(no.code, no.out).toBe(1);
      expect(no.out).toContain(appAt(home, place));
      expect(no.out).toMatch(
        /choose Quit Baoboo and take my AIs offline, move .+ to the Trash, then paste the (install )?command again/,
      );
      neverRan(home);
      fs.mkdirSync(path.join(home, ".Trash"), { recursive: true });
      fs.renameSync(appAt(home, place), path.join(home, ".Trash/Baoboo.app"));
      const yes = rig.run(home);
      expect(yes.code, yes.out).toBe(0);
      expect(versionOf(appAt(home, "own"))).toBe("1.2.3");
      expect(fs.existsSync(path.join(home, "damaged-ran"))).toBe(false);
      expect(data(home)).toBe("the owner's data\n");
    });
  }

  it("no fresh copy to be had: nothing is removed, and the same command works later", () => {
    const home = damagedHome("own");
    fs.writeFileSync(path.join(home, "answer-yes"), "");
    rig.publish(path.join(rig.root, "nothing-here"));
    const no = rig.run(home, ["--uninstall", "--delete-keys"]);
    rig.publish(rig.releases.old);
    expect(no.code, no.out).toBe(1);
    expect(no.out).toContain("Nothing was removed. To try again, run the removal command again.");
    expect(no.out).not.toContain("Nothing was installed");
    neverRan(home);
    expect(data(home)).toBe("the owner's data\n");
    expect(fs.existsSync(record(home))).toBe(true);
    const yes = rig.run(home, ["--uninstall", "--delete-keys"]);
    expect(yes.code, yes.out).toBe(0);
    expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
  });

  it("a fresh copy that fails the check is not used", () => {
    const home = damagedHome("own");
    fs.writeFileSync(path.join(home, "answer-yes"), "");
    const bad = path.join(rig.root, "bad-release");
    fs.cpSync(rig.releases.old, bad, { recursive: true });
    const tar = fs
      .readdirSync(path.join(bad, "1.2.3"))
      .find((n) => n.endsWith("-mac-universal.app.tar.gz"));
    fs.appendFileSync(path.join(bad, "1.2.3", tar), "x");
    rig.publish(bad);
    const r = rig.run(home, ["--uninstall", "--delete-keys"]);
    rig.publish(rig.releases.old);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("didn't pass Baoboo's safety check, so it was not used");
    expect(nodeLog(home)).toBe("");
    neverRan(home);
    expect(data(home)).toBe("the owner's data\n");
  });

  it("a checked copy in the Trash is used first, without a download", () => {
    const home = damagedHome("own");
    fs.writeFileSync(path.join(home, "answer-yes"), "");
    standInApp(path.join(home, ".Trash"), "1.0.0");
    rig.publish(path.join(rig.root, "nothing-here"));
    const r = rig.run(home, ["--uninstall", "--delete-keys"]);
    rig.publish(rig.releases.old);
    expect(r.code, r.out).toBe(0);
    neverRan(home);
    expect(nodeLog(home)).toContain(path.join(home, ".Trash/Baoboo.app"));
    expect(fs.existsSync(appAt(home, "own"))).toBe(false);
  });

  it("something else in the app's place is left alone, and the data can still be erased", () => {
    const home = damagedHome("own");
    fs.writeFileSync(path.join(home, "answer-yes"), "");
    fs.writeFileSync(path.join(appAt(home, "own"), "Contents/Info.plist"), "not a plist");
    const r = rig.run(home, ["--uninstall", "--delete-keys"]);
    expect(r.code, r.out).toBe(0);
    neverRan(home);
    expect(r.out).toContain(`Left alone: ${appAt(home, "own")} (it no longer looks like`);
    expect(fs.existsSync(appAt(home, "own"))).toBe(true);
    expect(fs.existsSync(path.join(home, ".baoboo"))).toBe(false);
  });

  function replacedHome(version) {
    const home = rig.newHome();
    rig.publish(rig.releases.old);
    expect(rig.run(home).code).toBe(0);
    fs.mkdirSync(path.join(home, ".Trash"), { recursive: true });
    fs.renameSync(appAt(home, "own"), path.join(home, ".Trash/Baoboo.app"));
    standInApp(path.join(home, "Applications"), version);
    return home;
  }

  it("a development build in the place of the app in the Trash: the Trash copy removes Baoboo, the build stays", () => {
    const home = replacedHome("9.9.9");
    const app = appAt(home, "own");
    fs.rmSync(path.join(app, "Contents/_CodeSignature"), { recursive: true });
    fs.writeFileSync(path.join(app, "Contents/mine"), "work\n");
    const r = rig.run(home, ["--uninstall"]);
    expect(r.code, r.out).toBe(0);
    expect(nodeLog(home)).toContain(path.join(home, ".Trash/Baoboo.app"));
    expect(r.out).toContain(`Left alone: ${app} (missing, or not the app this command installed).`);
    expect(read(path.join(app, "Contents/mine"))).toBe("work\n");
    expect(versionOf(app)).toBe("9.9.9");
  });

  it("a separately downloaded signed copy in the old place is left alone (another folder, our release signature)", () => {
    const home = replacedHome("1.3.0");
    const app = appAt(home, "own");
    const r = rig.run(home, ["--uninstall"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Left alone: ${app} (missing, or not the app this command installed).`);
    expect(versionOf(app)).toBe("1.3.0");
  });

  function updatedItself(home, follow) {
    const app = appAt(home, "own");
    const before = fs.readFileSync(record(home), "utf8");
    const fresh = path.join(home, "Applications/.tauri_updated_app");
    standInApp(fresh, "1.3.0");
    fs.renameSync(app, path.join(home, "Applications/.tauri_current_app"));
    fs.renameSync(path.join(fresh, "Baoboo.app"), app);
    fs.rmSync(path.join(home, "Applications/.tauri_current_app"), { recursive: true });
    fs.rmSync(fresh, { recursive: true });
    if (follow) {
      const id = spawnSync("/usr/bin/stat", ["-f", "%i:%B", app], {
        encoding: "utf8",
      }).stdout.trim();
      expect(before).not.toContain(`id=${id}\n`);
      fs.writeFileSync(record(home), before.replace(/^id=.*$/m, `id=${id}`));
    }
    return app;
  }

  it("the app updated itself once and its record followed: --uninstall removes it", () => {
    const home = rig.newHome();
    rig.publish(rig.releases.old);
    expect(rig.run(home).code).toBe(0);
    const app = updatedItself(home, true);
    const r = rig.run(home, ["--uninstall"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Removed ${app}`);
    expect(fs.existsSync(app)).toBe(false);
  });

  it("a new folder the record does not name is never deleted, even with our release signature", () => {
    const home = rig.newHome();
    rig.publish(rig.releases.old);
    expect(rig.run(home).code).toBe(0);
    const app = updatedItself(home, false);
    const r = rig.run(home, ["--uninstall"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Left alone: ${app} (missing, or not the app this command installed).`);
    expect(versionOf(app)).toBe("1.3.0");
  });
});

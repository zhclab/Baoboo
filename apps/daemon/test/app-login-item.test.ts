// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  appLoginFile,
  removeStaleAppLoginItem,
  type AppLoginDeps,
} from "../src/commands/app-login-item.js";

const HOME = "/tmp/scratch-home";
const APP = "/Applications/Baoboo.app/Contents/MacOS/baoboo-desktop";
const plist = (program: string) =>
  `<plist><dict><key>Label</key><string>Baoboo</string><key>ProgramArguments</key><array><string>${program}</string></array></dict></plist>`;

function deps(files: Record<string, string>, calls: string[]): AppLoginDeps {
  return {
    platform: "darwin",
    userHome: HOME,
    uid: 501,
    exists: (p) => p in files,
    read: (p) => files[p] ?? "",
    remove: (p) => {
      calls.push(`rm ${p}`);
      delete files[p];
    },
    launchctl: async (a) => void calls.push(a.join(" ")),
  };
}

describe("the app's login item after an uninstall", () => {
  it("is unloaded, then deleted, when the app it starts is gone", async () => {
    const calls: string[] = [];
    const files = { [appLoginFile(HOME)]: plist(APP) };
    expect(await removeStaleAppLoginItem(deps(files, calls))).toBe("removed");
    expect(calls).toEqual(["bootout gui/501/Baoboo", `rm ${appLoginFile(HOME)}`]);
  });
  it("is kept while the app is still installed", async () => {
    const calls: string[] = [];
    const files = { [appLoginFile(HOME)]: plist(APP), [APP]: "" };
    expect(await removeStaleAppLoginItem(deps(files, calls))).toBe("kept");
    expect(calls).toEqual([]);
  });
  it("is kept when it starts another program", async () => {
    const calls: string[] = [];
    const files = { [appLoginFile(HOME)]: plist("/Applications/Other.app/Contents/MacOS/other") };
    expect(await removeStaleAppLoginItem(deps(files, calls))).toBe("kept");
    expect(calls).toEqual([]);
  });
  it("does nothing when there is none, or off macOS", async () => {
    const calls: string[] = [];
    expect(await removeStaleAppLoginItem(deps({}, calls))).toBe("none");
    const linux = {
      ...deps({ [appLoginFile(HOME)]: plist(APP) }, calls),
      platform: "linux" as const,
    };
    expect(await removeStaleAppLoginItem(linux)).toBe("none");
    expect(calls).toEqual([]);
  });
});

describe("baoboo uninstall and the app's login item", () => {
  it("removes it and says so; a check that failed says what to turn off", async () => {
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { uninstallCommand } = await import("../src/commands/uninstall.js");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-applogin-"));
    try {
      const say = async (r: "removed" | "failed" | "kept") => {
        const out: string[] = [];
        await uninstallCommand({
          home: path.join(d, ".baoboo"),
          deps: {
            service: async () => "none",
            stopBackground: async () => "not-running" as never,
            stopPid: () => true,
            userHome: d,
            isTty: false,
            appLoginItem: async () => r,
          },
          out: (l) => out.push(l),
          env: {},
          execPath: "/Applications/Baoboo.app/Contents/MacOS/baoboo-node",
        });
        return out.join("\n");
      };
      expect(await say("removed")).toContain(
        "Launch at login for the removed Baoboo app: removed.",
      );
      expect(await say("failed")).toContain("turn off Launch at login in its menu");
      expect(await say("kept")).not.toMatch(/Launch at login/);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("a path with XML-escaped characters", () => {
  it("the review's proof: an app at '…Apps & Tools…' that is still installed keeps its login item", async () => {
    const calls: string[] = [];
    const app = "/Users/x/Apps & Tools/Baoboo.app/Contents/MacOS/baoboo-desktop";
    const files = { [appLoginFile(HOME)]: plist(app.replace(/&/g, "&amp;")), [app]: "" };
    expect(await removeStaleAppLoginItem(deps(files, calls))).toBe("kept");
    expect(calls).toEqual([]);
  });
  it("is still removed once that app is gone; numeric references are read too; a bare & is not ours", async () => {
    const calls: string[] = [];
    const app = "/Users/x/Apps & Tools/Baoboo.app/Contents/MacOS/baoboo-desktop";
    expect(
      await removeStaleAppLoginItem(
        deps({ [appLoginFile(HOME)]: plist(app.replace(/&/g, "&#38;")) }, calls),
      ),
    ).toBe("removed");
    const kept: string[] = [];
    expect(await removeStaleAppLoginItem(deps({ [appLoginFile(HOME)]: plist(app) }, kept))).toBe(
      "kept",
    );
    expect(kept).toEqual([]);
  });
});

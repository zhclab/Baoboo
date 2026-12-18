// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  othersSeatbelt,
  runKeepPaths,
  SYSTEM_DATA_DENY_ROOTS,
  tlsReopen,
  tlsRuntimeFiles,
} from "../src/adapters/policy.js";
import { claudeSandboxSettings, seatbeltArgv } from "../src/headless/sandbox.js";
import { sandboxSettings } from "../src/tasks/sandbox-claude.js";
import { askForkRules } from "../src/tasks/ask-claude.js";
import { onlyOn } from "./platform-skip.js";

type FsSettings = { sandbox: { filesystem: { denyRead: string[]; allowRead: string[] } } };

let root = "";
let outside = "";
const put = (rel: string, text = "x"): string => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-bn1-")));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-bn1-out-")));
  put("etc/ca-certificates/cert.pem");
  for (const v of ["openssl@3", "openssl@4", "openssl@3.5", "openssl"]) {
    put(`etc/${v}/openssl.cnf`, "openssl_conf = default_conf\n");
    fs.symlinkSync("../ca-certificates/cert.pem", path.join(root, `etc/${v}/cert.pem`));
    put(`etc/${v}/private/key.pem`, "SECRET KEY");
    put(`etc/${v}/certs/mine.pem`);
    put(`etc/${v}/ct_log_list.cnf`);
  }
  put("etc/gitconfig", "[user]\n\temail = owner@example.com\n");
  put("etc/wgetrc");
  put("etc/openssl-extra/openssl.cnf");
  put("etc/myopenssl@4/openssl.cnf");
  fs.mkdirSync(path.join(root, "etc/openssl@9/openssl.cnf"), { recursive: true });
  put("var/db/secret.db", "owner data");
  fs.writeFileSync(path.join(outside, "notes.txt"), "the owner's notes");
  fs.mkdirSync(path.join(root, "etc/openssl@5"));
  fs.symlinkSync(path.join(outside, "notes.txt"), path.join(root, "etc/openssl@5/openssl.cnf"));
  fs.mkdirSync(path.join(root, "etc/openssl@7"));
  fs.symlinkSync("../../var/db/secret.db", path.join(root, "etc/openssl@7/openssl.cnf"));
  fs.mkdirSync(path.join(root, "etc/openssl@8"));
  fs.symlinkSync("../gitconfig", path.join(root, "etc/openssl@8/cert.pem"));
  put("var/ssl6/openssl.cnf", "owner data in var");
  fs.symlinkSync("../var/ssl6", path.join(root, "etc/openssl@6"));
});
const R1_LINKS = [
  "etc/openssl@7/openssl.cnf",
  "etc/openssl@8/cert.pem",
  "etc/openssl@6/openssl.cnf",
];
const TLS_REAL_SHAPE =
  /\/etc\/(openssl(@\d+(\.\d+)*)?\/(openssl\.cnf|cert\.pem)|ca-certificates\/cert\.pem)$/;
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("the TLS files of any Homebrew OpenSSL", () => {
  it("every openssl@N folder's two public files and the CA bundle; nothing else of etc", () => {
    const etc = `${root}/etc`;
    const got = tlsRuntimeFiles([root, path.join(root, "no-such-prefix")]);
    const want = [
      `${etc}/ca-certificates/cert.pem`,
      ...["openssl", "openssl@3", "openssl@3.5", "openssl@4"].flatMap((v) => [
        `${etc}/${v}/openssl.cnf`,
        `${etc}/${v}/cert.pem`,
      ]),
    ];
    expect([...got].sort()).toEqual([...want].sort());
    for (const f of got) expect(fs.statSync(f).isFile()).toBe(true);
    expect(got.some((f) => f.includes(outside))).toBe(false);
  });

  it("a link inside the prefix to its var, to another etc file, or a linked OpenSSL folder is not opened", () => {
    const got = tlsRuntimeFiles([root]);
    for (const rel of R1_LINKS) {
      const f = path.join(root, rel);
      expect(got, rel).not.toContain(f);
      expect(got, rel).not.toContain(fs.realpathSync(f));
    }
    for (const f of got) {
      expect(f).not.toContain(`${root}/var/`);
      expect(f).not.toBe(`${root}/etc/gitconfig`);
      expect(fs.realpathSync(f).startsWith(`${root}/etc/`)).toBe(true);
      expect(fs.realpathSync(f)).toMatch(TLS_REAL_SHAPE);
    }
    const s = claudeSandboxSettings({
      execPolicy: "allow",
      denyPaths: [`${root}/etc`, `${root}/var`],
      workdir: "/Users/me/run",
      tlsFiles: got,
    }) as FsSettings;
    for (const a of s.sandbox.filesystem.allowRead.slice(1)) {
      expect(a.startsWith(`${root}/var`), a).toBe(false);
      expect(fs.realpathSync(a)).toMatch(TLS_REAL_SHAPE);
    }
  });

  it("this Mac: only files named by the rule, each one a file", () => {
    for (const f of tlsRuntimeFiles()) {
      expect(f).toMatch(TLS_REAL_SHAPE);
      expect(fs.realpathSync(f)).toMatch(TLS_REAL_SHAPE);
      expect(fs.statSync(f).isFile()).toBe(true);
    }
  });

  it("Claude Code's shell sandbox re-opens exactly those files a denied root holds, by name", () => {
    const tls = tlsRuntimeFiles([root]);
    const s = claudeSandboxSettings({
      execPolicy: "allow",
      denyPaths: [`${root}/etc`, `${root}/var`],
      workdir: "/Users/me/run",
      tlsFiles: [...tls, "/elsewhere/etc/openssl@4/openssl.cnf"],
    }) as FsSettings;
    expect(s.sandbox.filesystem.allowRead).toEqual(["/Users/me/run", ...tls]);
    expect(s.sandbox.filesystem.denyRead).toEqual([`${root}/etc`, `${root}/var`]);
    for (const a of s.sandbox.filesystem.allowRead.slice(1)) {
      expect(fs.statSync(a).isFile()).toBe(true);
      expect(a.startsWith(`${root}/var`)).toBe(false);
    }
    const t = JSON.parse(
      sandboxSettings([`${root}/etc`], "/Users/me/copy", "/Users/me/tmp", undefined, tls),
    ) as FsSettings;
    expect(t.sandbox.filesystem.allowRead).toEqual(["/Users/me/copy", "/Users/me/tmp", ...tls]);
    expect(tlsReopen(["/somewhere/else"], tls)).toEqual([]);
  });

  it("this Mac's system data roots: every file re-opened in a friend's shell is a TLS file of a Homebrew etc", () => {
    const s = claudeSandboxSettings({
      execPolicy: "allow",
      denyPaths: [...SYSTEM_DATA_DENY_ROOTS],
      workdir: "/Users/me/run",
    }) as FsSettings;
    expect(s.sandbox.filesystem.allowRead).toEqual([
      "/Users/me/run",
      ...tlsReopen([...SYSTEM_DATA_DENY_ROOTS]),
    ]);
  });

  it("a friend's file tools still never read the TLS files (only the shell starts programs)", () => {
    const rules = askForkRules({
      home: "/Users/me",
      project: "/Users/me/p",
      dataDir: "/Users/me/.baoboo",
      agentDir: "/Users/me/.baoboo/agents/a",
      links: {
        fs: { readdir: () => [], lstat: () => ({ dev: 1, ino: 1, nlink: 1, isFile: () => false }) },
      },
    });
    expect(rules.some((r) => r.includes("openssl"))).toBe(false);
  });
});

describe.skipIf(onlyOn(["darwin"], "macOS Seatbelt (/usr/bin/sandbox-exec)"))(
  "a Homebrew Node measured under a friend's Seatbelt",
  () => {
    const run = (cmd: string, args: string[]) => {
      const extras = {
        ...othersSeatbelt({ owned: [], keep: [], tlsFiles: () => tlsRuntimeFiles([root]) }),
        fixedDeny: [`${root}/etc`, `${root}/var`],
      };
      const plan = { home: root, writable: [], readOnly: [root], readOnlyFiles: [], deny: [] };
      return spawnSync("/usr/bin/sandbox-exec", seatbeltArgv(plan, cmd, args, extras), {
        encoding: "utf8",
        timeout: 20_000,
      });
    };
    const can = (rel: string): boolean => run("/bin/cat", [path.join(root, rel)]).status === 0;

    it("a Homebrew-Node stand-in that opens openssl@4/openssl.cnf at start starts", () => {
      const r = run("/bin/sh", [
        "-c",
        'cat "$1/etc/openssl@4/openssl.cnf" >/dev/null && cat "$1/etc/openssl@4/cert.pem" >/dev/null && echo started',
        "sh",
        root,
      ]);
      expect(r.stderr).toBe("");
      expect(r.stdout.trim()).toBe("started");
      for (const v of ["openssl@3", "openssl@3.5", "openssl"])
        expect(can(`etc/${v}/openssl.cnf`)).toBe(true);
    });

    it("the rest of the prefix's etc stays closed, and the re-opened files are not writable", () => {
      for (const rel of [
        "etc/gitconfig",
        "etc/wgetrc",
        "etc/openssl@4/private/key.pem",
        "etc/openssl@4/certs/mine.pem",
        "etc/openssl@4/ct_log_list.cnf",
        "etc/openssl-extra/openssl.cnf",
        "etc/myopenssl@4/openssl.cnf",
        "etc/openssl@5/openssl.cnf",
        ...R1_LINKS,
        "var/ssl6/openssl.cnf",
      ])
        expect(can(rel), rel).toBe(false);
      expect(run("/bin/ls", [path.join(root, "etc/openssl@4")]).status).not.toBe(0);
      const w = run("/bin/sh", [
        "-c",
        'echo x >> "$1"',
        "sh",
        path.join(root, "etc/openssl@4/openssl.cnf"),
      ]);
      expect(w.status).not.toBe(0);
      expect(fs.readFileSync(path.join(root, "etc/openssl@4/openssl.cnf"), "utf8")).toBe(
        "openssl_conf = default_conf\n",
      );
    });

    it("a project that is the Homebrew prefix keeps its var (and its etc) closed", () => {
      expect(can("var/db/secret.db")).toBe(false);
      expect(can("etc/gitconfig")).toBe(false);
    });

    it("the node running this test (on m6: Homebrew's node 26) starts under a friend's Seatbelt (no seam)", () => {
      const node = fs.realpathSync(process.execPath);
      const plan = {
        home: os.homedir(),
        writable: [],
        readOnly: [],
        readOnlyFiles: [],
        deny: [],
      };
      const extras = othersSeatbelt({
        keep: runKeepPaths(plan, node),
        program: node,
        PATH: process.env.PATH,
      });
      const r = spawnSync(
        "/usr/bin/sandbox-exec",
        seatbeltArgv(plan, node, ["-e", "console.log('started')"], extras),
        { encoding: "utf8", timeout: 20_000 },
      );
      expect(r.stderr).not.toMatch(/OpenSSL configuration error/);
      expect(r.stdout.trim()).toBe("started");
    });
  },
);

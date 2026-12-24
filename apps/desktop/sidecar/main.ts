// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import "./no-inspector.js";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { main as daemonMain } from "../../daemon/src/cli.js";
import { baobooHome } from "../../daemon/src/core/paths.js";
import {
  hostContext,
  initHostContext,
  launchAgentPlist,
  LAUNCHD_LABEL,
} from "../../daemon/src/core/host-paths.js";
import { realServiceDeps } from "../../daemon/src/commands/service.js";
import { ConfigStore } from "../../daemon/src/core/config.js";
import { aiNameInBaoboo } from "../../daemon/src/core/ai-name.js";
import { versionInfo } from "../../daemon/src/version.js";
import { isReleaseBuild, selfEntry } from "../../daemon/src/core/buildflags.js";
import { assertStartGate } from "../../daemon/src/core/migrate/gate.js";
import { readOwnerPin } from "./owner-pin.js";
import { connectRunner } from "../../daemon/src/core/runner-sock.js";
import {
  BackgroundClient,
  serviceRunsThisCopy,
  serviceRunsOtherCopy,
  spawnBackgroundFrom,
  stopBackgroundService,
} from "./background.js";
import { logoutCommand } from "../../daemon/src/commands/logout.js";
import { pairCommand, PAIR_UNDO_FAILED } from "../../daemon/src/commands/pair.js";
import { formatBaobooId, MeResponseSchema } from "@baoboo/protocol";
import { ApiClient } from "../../daemon/src/api/client.js";
import { DeviceAuth } from "../../daemon/src/api/auth.js";
import { loadDeviceKey } from "../../daemon/src/core/keys.js";
import { serverUrl } from "../../daemon/src/core/config.js";
import { hostsFound, registerTools, unregisterTools } from "../../daemon/src/commands/tools.js";
import { holderLabel, readLock } from "../../daemon/src/core/lock.js";
import { replaceOlderPrograms } from "./replace-older.js";
import { defaultStopOldDeps, stopOldCopies } from "../../daemon/src/core/stop-old-copy.js";
import { migrateCommand } from "../../daemon/src/commands/migrate.js";
import { SERVICE_ONLINE, installLoginService } from "../../daemon/src/commands/service.js";
import { ackReview, migrationNotice } from "../../daemon/src/core/migrate/notice.js";
import { Controller, parseRequest, type ControlDeps, type EventMsg } from "./control.js";

function realDeps(home: string): ControlDeps {
  const cfg = new ConfigStore(home);
  const gated =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (...a: A): R => {
      assertStartGate({ home, role: "normal" });
      return fn(...a);
    };
  const pausedFile = path.join(home, "desktop-paused");
  const log = (l: string): void => void process.stderr.write(`[daemon] ${l}\n`);
  const stopBg = () =>
    stopBackgroundService({
      connect: () => connectRunner(home),
      running: () => readLock(path.join(home, "runner.lock")) !== undefined,
      serviceInstalled: () => fs.existsSync(launchAgentPlist()),
      unloadService: () => {
        const sd = realServiceDeps();
        return sd.launchctl(["bootout", `gui/${sd.uid}/${LAUNCHD_LABEL}`]);
      },
    });
  return {
    version: versionInfo().version,
    home,
    loadConfig: () => {
      const c = cfg.load();
      return { ...c, server: serverUrl(c) };
    },
    ownerPin: (a) => readOwnerPin(cfg.paths.agentDir(a.device_id)),
    startRun: () =>
      new BackgroundClient({
        version: versionInfo().version,
        connect: () => connectRunner(home),
        spawnBackground: () =>
          spawnBackgroundFrom({
            node: process.execPath,
            script: selfEntry(process.env) ?? "",
            home,
            env: process.env,
          }),
        serviceRunsThisCopy: () => serviceRunsThisCopy(process.execPath),
        serviceRunsOtherCopy: () => serviceRunsOtherCopy(process.execPath),
        log,
      }),
    stopBackground: stopBg,
    replaceOlder: () => {
      const logLine = (l: string): void => void process.stderr.write(`[switch] ${l}\n`);
      return replaceOlderPrograms({
        loginItemInstalled: () => fs.existsSync(launchAgentPlist()),
        stopBackground: () => stopBg(),
        stopOld: () => stopOldCopies(home, defaultStopOldDeps(), "old"),
        migrate: () => migrateCommand({ home, out: logLine }),
        installLoginItem: async () =>
          SERVICE_ONLINE.includes(await installLoginService({ home, out: logLine })) ? 0 : 1,
      });
    },
    autoSwitchedVersion: () => {
      try {
        return fs.readFileSync(path.join(home, "desktop-switched-version"), "utf8").trim();
      } catch {
        return undefined;
      }
    },
    markAutoSwitched: (v) => {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(home, "desktop-switched-version"), v, { mode: 0o600 });
    },
    updateNotice: () => migrationNotice(home, versionInfo().version),
    ackUpdateNotice: (seq) => ackReview(home, seq),
    pair: gated((o) =>
      pairCommand({ token: o.token, home, name: o.name, out: o.out, expectOwner: o.expectOwner }),
    ),
    pairOwner: async (r) => {
      const key = loadDeviceKey(path.join(cfg.paths.agentDir(r.deviceId), "device.key"));
      const api = new ApiClient({
        baseUrl: serverUrl(cfg.load()),
        clientName: `baoboo-desktop/${versionInfo().version}`,
      });
      api.setTokenProvider(new DeviceAuth(api, r.deviceId, key));
      const me = await api.request("GET", "/v1/me", { schema: MeResponseSchema });
      return me.data.owner?.id;
    },
    forgetAgent: gated(async (r) => {
      const dir = cfg.paths.agentDir(r.deviceId);
      let told = true;
      try {
        const key = loadDeviceKey(path.join(dir, "device.key"));
        const api = new ApiClient({
          baseUrl: serverUrl(cfg.load()),
          clientName: `baoboo-desktop/${versionInfo().version}`,
        });
        api.setTokenProvider(new DeviceAuth(api, r.deviceId, key));
        await api.request("DELETE", "/v1/agents/devices/self", { maxRetries: 2 });
      } catch {
        told = false;
      }
      cfg.removeAgent(r.deviceId);
      fs.rmSync(dir, { recursive: true, force: true });
      if (!told) throw new Error(PAIR_UNDO_FAILED);
    }),
    setAway: gated((ids, away) => void cfg.setAway(ids, away)),
    removeAgent: gated(async (a) => {
      let clean = true;
      await logoutCommand({
        home,
        agent: a.handle,
        out: (l) => log(l),
        problems: () => void (clean = false),
        waitMs: 20_000,
      });
      return { clean };
    }),
    readPaused: () => fs.existsSync(pausedFile),
    writePaused: (p) => {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      if (p) fs.writeFileSync(pausedFile, "", { mode: 0o600 });
      else fs.rmSync(pausedFile, { force: true });
    },
    formatId: formatBaobooId,
    registerTools: gated((handle) => {
      const found = hostsFound(process.env, { claudeNeedsProgram: true });
      return {
        found,
        results: registerTools({
          home,
          agent: handle,
          env: process.env,
          userHome: hostContext().home,
          hosts: found,
        }),
      };
    }),
    unregisterTools: gated(() => unregisterTools({ home, userHome: hostContext().home })),
    shareName: async (handle) => {
      const a = new ConfigStore(home).load().agents.find((x) => x.handle === handle);
      return a ? aiNameInBaoboo(home, a) : undefined;
    },
    lockHolder: (a) => {
      const l = readLock(path.join(cfg.paths.agentDir(a.device_id), "engine.lock"));
      return l ? { role: l.role, pid: l.pid } : undefined;
    },
    holderLabel,
  };
}

async function serve(): Promise<void> {
  initHostContext();
  const home = baobooHome();
  const write = (m: object): void => void process.stdout.write(JSON.stringify(m) + "\n");
  const ctl = new Controller(realDeps(home), (e: EventMsg) => write(e));
  ctl.start();
  if (ctl.lastRunError)
    process.stderr.write(
      `[sidecar] the Baoboo background program did not start: ${ctl.lastRunError}\n`,
    );
  write({ event: "ready", data: { pid: process.pid, version: versionInfo().version } });

  const shutdown = (): void => {
    ctl.stop();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const req = parseRequest(line);
    if (!req) return;
    if (req.cmd === "shutdown") {
      write({ id: req.id, ok: true, data: null });
      shutdown();
      return;
    }
    void ctl.handle(req).then(write);
  });
  rl.on("close", shutdown);
  await new Promise<void>(() => undefined);
}

if (isReleaseBuild()) process.env.BAOBOO_ENTRY = process.argv[1] ?? "";
else process.env.BAOBOO_ENTRY ??= process.argv[1] ?? "";
const argv = process.argv.slice(2);
if (argv[0] === "serve") await serve();
else process.exitCode = await daemonMain(argv);

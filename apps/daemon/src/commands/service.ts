// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { SWITCH_OLD_COPY } from "../core/update-words.js";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "../core/host-spawn.js";
import { connectRunner } from "../core/runner-sock.js";
import { anyRunning, readLock, type LockInfo } from "../core/lock.js";
import { drainBoundMs } from "./run-drain.js";
import { diskImageRefusal } from "../adapters/connect.js";
import { restartAfterInstall } from "./after-install.js";
import { shellQuoted, shownCommands } from "./app-entry.js";
import { isCodeLoadingEnv, selfEntry } from "../core/buildflags.js";
import type { RestartObservation, RestartRefusal, ServiceRefusal } from "./install-readiness.js";

import {
  LAUNCHD_LABEL as SERVICE_LABEL,
  SYSTEMD_UNIT,
  hostContext,
  launchAgentPlist,
  systemdUserUnit,
} from "../core/host-paths.js";

export { SERVICE_LABEL, SYSTEMD_UNIT };

export interface PlistInput {
  label?: string;
  node: string;
  script: string;
  home: string;
  path?: string;
  server?: string;
  extraEnv?: Array<[string, string]>;
}

export { servicePath } from "../core/service-path.js";
import { servicePath } from "../core/service-path.js";

export const SERVICE_ENV = "BAOBOO_SERVICE";

function serviceEnv(i: PlistInput): Array<[string, string]> {
  const env: Array<[string, string]> = [["BAOBOO_HOME", i.home]];
  const p = servicePath(i.path);
  if (p) env.push(["PATH", p]);
  if (i.server) env.push(["BAOBOO_SERVER", i.server]);
  env.push(["BAOBOO_NO_UPDATE_CHECK", "1"]);
  env.push([SERVICE_ENV, "1"]);
  const have = new Set(env.map(([k]) => k));
  for (const [k, v] of i.extraEnv ?? []) if (!have.has(k) && !isCodeLoadingEnv(k)) env.push([k, v]);
  return env;
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const str = (s: string): string => `<string>${esc(s)}</string>`;

export const THROTTLE_S = 60;
export const STOP_WAIT_S = Math.ceil(drainBoundMs([{}]) / 1000) + 60;
export const START_LIMIT_INTERVAL_S = 900;
export const START_LIMIT_BURST = 5;

export const APP_BUNDLE_ID = "com.heybaoboo.desktop";

const LOGIN_ITEM_FROM_IMAGE = (node: string, script: string): string | undefined =>
  diskImageRefusal([node, script], "it cannot start when you log in");

export function buildPlist(i: PlistInput): string {
  const args = [i.node, i.script, "run"];
  const logs = path.join(i.home, "logs");
  const env = serviceEnv(i);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(i.label ?? SERVICE_LABEL)}
  <key>AssociatedBundleIdentifiers</key>
  <array>
    ${str(APP_BUNDLE_ID)}
  </array>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    ${str(a)}`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env.map(([k, v]) => `    <key>${esc(k)}</key>\n    ${str(v)}`).join("\n")}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>${THROTTLE_S}</integer>
  <key>ExitTimeOut</key>
  <integer>${STOP_WAIT_S}</integer>
  <key>StandardOutPath</key>
  ${str(path.join(logs, "launchd.out.log"))}
  <key>StandardErrorPath</key>
  ${str(path.join(logs, "launchd.err.log"))}
</dict>
</plist>
`;
}

export const unitWord = (s: string): string =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

export function buildUnit(i: PlistInput): string {
  const args = [i.node, i.script, "run"];
  const env = serviceEnv(i);
  return `[Unit]
Description=Baoboo: keeps your AIs online
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=${START_LIMIT_INTERVAL_S}
StartLimitBurst=${START_LIMIT_BURST}

[Service]
ExecStart=${args.map(unitWord).join(" ")}
${env.map(([k, v]) => `Environment=${unitWord(`${k}=${v}`)}`).join("\n")}
Restart=always
RestartPreventExitStatus=0
SuccessExitStatus=143
RestartSec=${THROTTLE_S}
TimeoutStopSec=${STOP_WAIT_S}

[Install]
WantedBy=default.target
`;
}

export interface ServiceDeps {
  platform: NodeJS.Platform;
  userHome: string;
  uid: number;
  launchctl: (args: string[]) => Promise<{ code: number; out: string }>;
  systemctl?: (args: string[]) => Promise<{ code: number; out: string }>;
  env?: NodeJS.ProcessEnv;
  sleep?: (ms: number) => Promise<void>;
  drainWaitMs?: number;
  loginctl?: (args: string[]) => Promise<{ code: number; out: string }>;
  label?: string;
}

const labelOf = (d: ServiceDeps): string => d.label ?? SERVICE_LABEL;

const NO_SCREEN_CODE = 125;
const noScreen = (r: { code: number; out: string }): boolean =>
  r.code === NO_SCREEN_CODE || /\b125: Domain does not support specified action/.test(r.out);
export const NO_SCREEN_LINE =
  "You are not logged in on this Mac's own screen right now (this runs over SSH or in the background), so Baoboo can't be set to start when you log in from here.";
export const NO_SCREEN_KEPT_LINE =
  "You are not logged in on this Mac's own screen right now (this runs over SSH or in the background), so the updated login item could not be started from here.";
export const NO_SCREEN_FIX =
  "log in on the Mac's own screen, open Terminal there and run:\n  baoboo service install\nUntil then, to keep your AI online here, run:\n  baoboo run";

export const unitPath = (userHome: string, env: NodeJS.ProcessEnv = {}): string =>
  systemdUserUnit(userHome, env);

export function realServiceDeps(): ServiceDeps {
  return {
    platform: process.platform,
    userHome: hostContext().home,
    uid: process.getuid?.() ?? 0,
    env: process.env,
    loginctl: (args) =>
      new Promise((resolve) =>
        execFile("loginctl", args, { timeout: 15000 }, (err, stdout, stderr) =>
          resolve({ code: err ? 1 : 0, out: `${stdout}${stderr}` }),
        ),
      ),
    systemctl: (args) =>
      new Promise((resolve) =>
        execFile("systemctl", ["--user", ...args], { timeout: 15000 }, (err, stdout, stderr) =>
          resolve({
            code: err
              ? typeof (err as { code?: unknown }).code === "number"
                ? ((err as { code?: number }).code ?? 1)
                : 127
              : 0,
            out: `${stdout}${stderr}`,
          }),
        ),
      ),
    launchctl: (args) =>
      new Promise((resolve) =>
        execFile("launchctl", args, { timeout: 15000 }, (err, stdout, stderr) =>
          resolve({
            code: err ? ((err as { code?: number }).code ?? 1) : 0,
            out: `${stdout}${stderr}`,
          }),
        ),
      ),
  };
}

export type AskedRestart =
  | { kind: "asked"; holder: LockInfo }
  | { kind: "not_service" }
  | { kind: "idle" }
  | { kind: "busy" };

export async function askRunnerRestart(
  home: string,
  o: { sleep?: (ms: number) => Promise<void>; waitMs?: number; retryMs?: number } = {},
): Promise<AskedRestart> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lock = path.join(home, "runner.lock");
  const end = Date.now() + (o.waitMs ?? 60_000);
  for (;;) {
    const c = await connectRunner(home, { timeoutMs: 1500 });
    if (c.ok) {
      try {
        const st = await c.client.request<{ service?: boolean }>("status");
        if (!st.service) return { kind: "not_service" };
        let holder = readLock(lock);
        for (let i = 0; i < 10 && holder && !(holder.pid > 0); i++) {
          await sleep(100);
          holder = readLock(lock);
        }
        if (!holder) return { kind: "not_service" };
        await c.client.request("restart");
        return { kind: "asked", holder };
      } catch {
      } finally {
        c.client.close();
      }
    }
    const h = readLock(lock);
    let alive = false;
    if (h) {
      try {
        alive = h.pid > 0 ? (process.kill(h.pid, 0), true) : true;
      } catch (e) {
        alive = (e as NodeJS.ErrnoException).code === "EPERM";
      }
    }
    if (!alive) return { kind: "idle" };
    if (Date.now() >= end) return { kind: "busy" };
    await sleep(o.retryMs ?? 2000);
  }
}

export const RESTART_BUSY_TEXT =
  "Baoboo is still finishing answers, so it was not restarted. The new version starts when it restarts; to do that now, run:\n  baoboo service restart";

export async function restartLoginService(
  d: ServiceDeps = realServiceDeps(),
  o: {
    say?: (l: string) => void;
    running?: () => boolean;
    home?: string;
    observe?: (proof: RestartObservation) => void;
    env?: NodeJS.ProcessEnv;
    argv1?: string;
    why?: "update" | "restart";
  } = {},
): Promise<"restarted" | "needed" | "failed" | "none"> {
  const lead = o.why === "restart" ? "" : "Baoboo was updated. ";
  const leadBut = o.why === "restart" ? "" : "Baoboo was updated, but ";
  const requested = (): "restarted" => {
    o.observe?.({ kind: "requested" });
    return "restarted";
  };
  const none = (): "none" => {
    o.observe?.({ kind: "none" });
    return "none";
  };
  const refused = (reason: RestartRefusal, detail?: string): "failed" | "needed" => {
    o.observe?.({ kind: "refused", reason, ...(detail ? { detail } : {}) });
    return reason === "no_screen" || reason === "busy" || reason === "not_stopped"
      ? "needed"
      : "failed";
  };
  const running = () => o.running?.() ?? (o.home !== undefined && anyRunning(o.home));
  if (o.observe) {
    if (!o.home) return refused("unknown");
    const withoutJob = (optedOut: boolean) =>
      running() ? refused("not_stopped") : optedOut ? refused("declined") : none();
    if (readServiceChoice(o.home) === "off") return withoutJob(true);
    const login = await checkLoginService({ home: o.home, deps: d, env: o.env, self: o.argv1 });
    switch (login.state) {
      case "absent":
        return withoutJob(false);
      case "foreign":
      case "other_copy":
      case "no_screen":
      case "gave_up":
      case "unsupported":
      case "unknown":
        return refused(login.state);
      case "config_unread":
        return refused("unknown");
    }
  }
  if (o.home) {
    const a = await askRunnerRestart(o.home, { sleep: d.sleep });
    if (a.kind === "asked") {
      o.say?.(`${lead}Baoboo gives active answers time to finish before restarting.`);
      return requested();
    }
    if (a.kind === "not_service" && o.observe) return running() ? refused("not_stopped") : none();
    if (a.kind === "busy") {
      o.say?.(`${lead}${RESTART_BUSY_TEXT}`);
      return refused("busy");
    }
  }
  if (d.platform === "darwin" && fs.existsSync(plistPath(d.userHome, labelOf(d)))) {
    const r = await d.launchctl(["kickstart", "-k", `gui/${d.uid}/${labelOf(d)}`]);
    if (r.code === 0) return requested();
    o.say?.(
      noScreen(r)
        ? `${lead}You are not logged in on this Mac's own screen, so nothing is running from the login item now; Baoboo starts the next time you log in on the Mac's own screen.`
        : `${leadBut}${leadBut ? "restarting" : "Restarting"} it failed (${r.out.trim() || `code ${r.code}`}). To fix it, run:\n  baoboo service install`,
    );
    return noScreen(r) ? refused("no_screen") : refused("failed", r.out.trim());
  }
  if (d.platform === "linux" && fs.existsSync(unitPath(d.userHome, d.env)) && d.systemctl) {
    const r = await d.systemctl(["restart", SYSTEMD_UNIT]);
    if (r.code === 0) return requested();
    o.say?.(
      `${leadBut}${leadBut ? "restarting" : "Restarting"} it failed (${r.out.trim() || "no answer"}). To fix it, run:\n  systemctl --user reset-failed ${SYSTEMD_UNIT} && systemctl --user restart ${SYSTEMD_UNIT}`,
    );
    return refused("failed", r.out.trim());
  }
  if (o.running?.()) {
    o.say?.(`Baoboo was updated, but ${SWITCH_OLD_COPY}`);
    return refused("not_stopped");
  }
  return none();
}

export type LoginServiceRemoval = "removed" | "none" | "foreign";

export const plistPath = (userHome: string, label = SERVICE_LABEL): string =>
  launchAgentPlist(userHome, label);

export async function serviceCommand(o: {
  sub: string | undefined;
  home: string;
  agent?: string;
  env?: NodeJS.ProcessEnv;
  argv1?: string;
  out?: (l: string) => void;
  deps?: ServiceDeps;
  removing?: (r: LoginServiceRemoval) => void;
  refusal?: (reason: ServiceRefusal, detail?: string) => void;
  sameHomeOnly?: boolean;
  restartObservation?: (proof: RestartObservation) => void;
}): Promise<number> {
  const out = o.removing ? () => undefined : (o.out ?? ((l) => process.stdout.write(l + "\n")));
  const d = o.deps ?? realServiceDeps();
  const env = o.env ?? process.env;
  if (d.platform !== "darwin" && d.platform !== "linux") {
    o.refusal?.("unsupported");
    out(
      "Starting at login is available on macOS and Linux. Here, keep your AI online by starting this from your own service manager:\n  baoboo run",
    );
    return 1;
  }
  if (o.sub === "restart")
    return restartAfterInstall(o.home, (l) => out(shownCommands(env, l)), {
      restartService: (say, observe) =>
        restartLoginService(d, {
          say,
          home: o.home,
          why: "restart",
          ...(observe ? { observe, env, argv1: o.argv1 } : {}),
        }),
      ...(o.restartObservation ? { observe: o.restartObservation } : {}),
    });
  if (o.sub === "install" || o.sub === "uninstall") {
    const no = sudoRefusal(d, env);
    if (no) {
      o.refusal?.("refused");
      out(no);
      return 1;
    }
  }
  if (o.sub === "install") {
    const argv1 = o.argv1 ?? process.argv[1];
    const no = LOGIN_ITEM_FROM_IMAGE(process.execPath, argv1 ?? "");
    if (no) {
      out(no);
      return 1;
    }
  }
  if (d.platform === "linux") return linuxService(o, d, out, env);
  const label = labelOf(d);
  const file = plistPath(d.userHome, label);
  const target = `gui/${d.uid}`;
  switch (o.sub) {
    case "install": {
      const argv1 = o.argv1 ?? process.argv[1];
      if (!argv1) {
        out(
          "Baoboo can't tell where it is installed, so starting at login was not turned on. Run this again from a terminal:\n  baoboo service install",
        );
        return 1;
      }
      if (o.sameHomeOnly && readServiceChoice(o.home) === "off") {
        o.refusal?.("declined");
        return 1;
      }
      if (noScreen(await d.launchctl(["print", target]))) {
        o.refusal?.("no_screen");
        out(`${NO_SCREEN_LINE} To fix it, ${NO_SCREEN_FIX}`);
        return 1;
      }
      const cur = readServiceFile(file, "plist", label);
      if (cur.kind === "foreign") {
        o.refusal?.("foreign");
        out(foreignSentence(cur.file));
        return 1;
      }
      if (
        o.sameHomeOnly &&
        cur.kind === "ours" &&
        !sameFile(new Map(cur.shape.env).get("BAOBOO_HOME") ?? "", o.home)
      ) {
        o.refusal?.("other_copy");
        return 1;
      }
      const script = fs.realpathSync(argv1);
      fs.mkdirSync(path.join(o.home, "logs"), { recursive: true, mode: 0o700 });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (o.agent) out(AGENT_IGNORED);
      writeServiceFile(
        file,
        buildPlist({
          label,
          node: process.execPath,
          script,
          home: o.home,
          path: env.PATH,
          server: env.BAOBOO_SERVER,
        }),
      );
      let failedDetail: string | undefined;
      const replaced = await replaceLaunchAgent(
        d,
        o.home,
        target,
        file,
        label,
        out,
        cur.kind === "ours",
        (detail) => {
          failedDetail = detail;
        },
      );
      if (replaced !== "ok") {
        o.refusal?.(replaced, failedDetail);
        return 1;
      }
      rememberServiceChoice(o.home, "on");
      out("Installed. The background job starts at login and starts again if it crashes.");
      out(`Logs: ${path.join(o.home, "logs", "launchd.out.log")} and launchd.err.log`);
      out("To remove it, run:\n  baoboo service uninstall");
      return 0;
    }
    case "uninstall": {
      const cur = readServiceFile(file, "plist", label);
      if (!o.removing) rememberServiceChoice(o.home, "off");
      o.removing?.(cur.kind === "ours" ? "removed" : cur.kind === "foreign" ? "foreign" : "none");
      if (cur.kind === "foreign") {
        out(
          `${cur.file} was not made by Baoboo, so it was left as it is. If you want it gone too, move it to your Desktop:\n  ${moveAside(cur.file)}`,
        );
        return 1;
      }
      await d.launchctl(["bootout", `${target}/${label}`]);
      fs.rmSync(file, { force: true });
      out(
        cur.kind === "ours"
          ? "Removed. Baoboo no longer starts at login."
          : "It was not installed, and connecting will not set it up again. To set it up, run:\n  baoboo service install",
      );
      return 0;
    }
    case "status": {
      const c = await checkLoginService({ home: o.home, deps: d, env, self: o.argv1 });
      const p = programStatus(c, undefined, d.platform);
      out(p.line);
      if (p.fix) out(`To fix: ${p.fix}`);
      if (c.file) out(`File: ${c.file}`);
      return 0;
    }
    default:
      out("usage: baoboo service install | uninstall | status | restart");
      return 2;
  }
}

const NO_SYSTEMD =
  "Starting at login can't be turned on here: Linux's service manager is not running (for example in a container). " +
  "Once you are logged in normally, this turns on starting at login:\n  baoboo service install\n" +
  "Until then, keep your AI online by running this (in tmux or screen, or from your own service manager):\n  baoboo run";

const systemdUsable = async (d: ServiceDeps, env: NodeJS.ProcessEnv): Promise<boolean> =>
  !!d.systemctl &&
  !!(d.env ?? env).XDG_RUNTIME_DIR &&
  (await d.systemctl(["show-environment"])).code === 0;

async function linuxService(
  o: {
    sub: string | undefined;
    home: string;
    agent?: string;
    argv1?: string;
    removing?: (r: LoginServiceRemoval) => void;
  },
  d: ServiceDeps,
  out: (l: string) => void,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const ctl = d.systemctl;
  switch (o.sub) {
    case "install": {
      if (!(await systemdUsable(d, env))) {
        out(NO_SYSTEMD);
        return 1;
      }
      const argv1 = o.argv1 ?? process.argv[1];
      if (!argv1) {
        out(
          "Baoboo can't tell where it is installed, so starting at login was not turned on. Run this again from a terminal:\n  baoboo service install",
        );
        return 1;
      }
      const file = await managerUnitPath(d, env);
      const cur = readServiceFile(file, "unit", labelOf(d));
      if (cur.kind === "foreign") {
        out(foreignSentence(cur.file));
        return 1;
      }
      const script = fs.realpathSync(argv1);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (o.agent) out(AGENT_IGNORED);
      const text = buildUnit({
        node: process.execPath,
        script,
        home: o.home,
        path: env.PATH,
        server: env.BAOBOO_SERVER,
      });
      let before: string | undefined;
      try {
        before = fs.readFileSync(file, "utf8");
      } catch {
      }
      const running =
        before !== undefined &&
        before !== text &&
        (await ctl!(["is-active", SYSTEMD_UNIT])).code === 0;
      writeServiceFile(file, text);
      await ctl!(["daemon-reload"]);
      const r = await ctl!(["enable", "--now", SYSTEMD_UNIT]);
      if (r.code !== 0) {
        const why = r.out.trim() || `code ${r.code}`;
        if (before !== undefined) {
          writeServiceFile(file, before);
          await ctl!(["daemon-reload"]);
          await ctl!(["enable", SYSTEMD_UNIT]);
          out(
            `Your computer could not start the login item with the new settings (${why}), so the one that worked before is back. Nothing changed. To keep your AI online now, run:\n  baoboo run`,
          );
          return 1;
        }
        await ctl!(["disable", SYSTEMD_UNIT]);
        fs.rmSync(file, { force: true });
        await ctl!(["daemon-reload"]);
        out(
          `Your computer could not start the login item (${why}), so it was removed again. Baoboo won't start when you log in. To keep your AI online now, run:\n  baoboo run`,
        );
        return 1;
      }
      if (running && !(await drainThenRestart(d, o.home, out))) {
        out(
          `The new settings are written, but restarting Baoboo failed. Restart it: systemctl --user restart ${SYSTEMD_UNIT}`,
        );
        return 1;
      }
      rememberServiceChoice(o.home, "on");
      out("Installed. The background job starts at login and starts again if it crashes.");
      out(`Logs: journalctl --user -u ${SYSTEMD_UNIT}`);
      out(
        "To keep it running after you log out (a server): loginctl enable-linger $USER (your administrator may need to allow it).",
      );
      out("To remove it, run:\n  baoboo service uninstall");
      return 0;
    }
    case "uninstall": {
      if (!o.removing) rememberServiceChoice(o.home, "off");
      const file = (await systemdUsable(d, env))
        ? await managerUnitPath(d, env)
        : unitPath(d.userHome, d.env ?? env);
      const cur = readServiceFile(file, "unit", labelOf(d));
      o.removing?.(cur.kind === "ours" ? "removed" : cur.kind === "foreign" ? "foreign" : "none");
      if (cur.kind === "foreign") {
        out(
          `${cur.file} was not made by Baoboo, so it was left as it is. If you want it gone too, move it to your Desktop:\n  ${moveAside(cur.file)}`,
        );
        return 1;
      }
      if (ctl && (await systemdUsable(d, env))) await ctl(["disable", "--now", SYSTEMD_UNIT]);
      fs.rmSync(file, { force: true });
      if (ctl && (await systemdUsable(d, env))) await ctl(["daemon-reload"]);
      out(
        cur.kind === "ours"
          ? "Removed. Baoboo no longer starts at login."
          : "It was not installed, and connecting will not set it up again. To set it up, run:\n  baoboo service install",
      );
      return 0;
    }
    case "status": {
      const c = await checkLoginService({ home: o.home, deps: d, env, self: o.argv1 });
      const p = programStatus(c, undefined, d.platform);
      out(p.line);
      if (p.fix) out(`To fix: ${p.fix}`);
      if (c.file) out(`File: ${c.file}`);
      return 0;
    }
    default:
      out("usage: baoboo service install | uninstall | status | restart");
      return 2;
  }
}


const AGENT_IGNORED = "The login item serves every AI on this computer, so it ignores --agent.";

const unxml = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

export interface ServiceFileShape {
  args: string[];
  env: Array<[string, string]>;
}

export function parsePlist(text: string): ServiceFileShape | undefined {
  const arr = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text);
  if (!arr) return undefined;
  const args = [...arr[1]!.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unxml(m[1]!));
  const envd = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text);
  const env: Array<[string, string]> = envd
    ? [...envd[1]!.matchAll(/<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/g)].map(
        (m) => [unxml(m[1]!), unxml(m[2]!)] as [string, string],
      )
    : [];
  return { args, env };
}

const unWord = (s: string): string =>
  s.replace(/\\(.)|%%|\$\$/g, (m, c: string | undefined) => (c !== undefined ? c : m[0]!));
const words = (line: string): string[] =>
  [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => unWord(m[1]!));

export function parseUnit(text: string): ServiceFileShape | undefined {
  const exec = /^ExecStart=(.*)$/m.exec(text);
  if (!exec) return undefined;
  const args = words(exec[1]!);
  const env: Array<[string, string]> = [];
  for (const m of text.matchAll(/^Environment=(.*)$/gm)) {
    const w = words(m[1]!)[0];
    const i = w?.indexOf("=") ?? -1;
    if (w && i > 0) env.push([w.slice(0, i), w.slice(i + 1)]);
  }
  return { args, env };
}

export function namedAgent(shape: ServiceFileShape): string | undefined {
  const r = shape.args.indexOf("run");
  if (r < 0 || shape.args[r + 1] !== "--agent") return undefined;
  return shape.args[r + 2];
}

function installedService(
  d: ServiceDeps,
  env: NodeJS.ProcessEnv,
): { file: string; kind: "plist" | "unit"; text: string; shape: ServiceFileShape } | undefined {
  const kind = d.platform === "darwin" ? "plist" : "unit";
  const file =
    d.platform === "darwin"
      ? plistPath(d.userHome, labelOf(d))
      : d.platform === "linux"
        ? unitPath(d.userHome, d.env ?? env)
        : undefined;
  if (!file) return undefined;
  const f = readServiceFile(file, kind, labelOf(d));
  return f.kind === "ours" ? { file, kind, text: f.text, shape: f.shape } : undefined;
}

export function installedServicePath(
  d: ServiceDeps = realServiceDeps(),
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  try {
    return new Map(installedService(d, env)?.shape.env ?? []).get("PATH") || undefined;
  } catch {
    return undefined;
  }
}

export function migrateInstalledService(o: {
  deps?: ServiceDeps;
  env?: NodeJS.ProcessEnv;
  agent?: string;
  selfScript?: string;
  cgroup?: () => string;
  readOnly?: boolean;
}): { migrated: boolean; file?: string; thisProcess: boolean; wouldMigrate?: boolean } {
  const d = o.deps ?? realServiceDeps();
  const env = o.env ?? process.env;
  const svc = installedService(d, env);
  const named = svc ? namedAgent(svc.shape) : undefined;
  const thisProcess =
    !!o.agent &&
    ((d.platform === "darwin" && env.XPC_SERVICE_NAME === SERVICE_LABEL) ||
      (d.platform === "linux" && !!env.INVOCATION_ID && inServiceCgroup(o.cgroup)));
  if (!svc || named === undefined) return { migrated: false, thisProcess };
  const [node, script] = svc.shape.args;
  if (!script || !sameFile(script, o.selfScript ?? selfEntry(env) ?? ""))
    return { migrated: false, thisProcess };
  const envMap = new Map(svc.shape.env);
  const home = envMap.get("BAOBOO_HOME");
  if (!node || !script || !home) return { migrated: false, thisProcess };
  const extraEnv = svc.shape.env.filter(
    ([k]) =>
      !["BAOBOO_HOME", "PATH", "BAOBOO_SERVER", "BAOBOO_NO_UPDATE_CHECK", SERVICE_ENV].includes(k),
  );
  const input: PlistInput = {
    label: labelOf(d),
    node,
    script,
    home,
    path: envMap.get("PATH"),
    server: envMap.get("BAOBOO_SERVER"),
    extraEnv,
  };
  if (o.readOnly) return { migrated: false, file: svc.file, thisProcess, wouldMigrate: true };
  const text = svc.kind === "plist" ? buildPlist(input) : buildUnit(input);
  try {
    writeServiceFile(svc.file, text);
  } catch {
    return { migrated: false, thisProcess };
  }
  return { migrated: true, file: svc.file, thisProcess };
}

const sameFile = (a: string, b: string): boolean => {
  if (!a || !b) return false;
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
};

function inServiceCgroup(read?: () => string): boolean {
  let text: string;
  try {
    text = read ? read() : fs.readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    return false;
  }
  return text.split("\n").some((l) => l.trim().endsWith(`/${SYSTEMD_UNIT}`));
}

async function drainThenRestart(
  d: ServiceDeps,
  home: string,
  out: (l: string) => void,
): Promise<boolean> {
  const a = await askRunnerRestart(home, { sleep: d.sleep });
  if (a.kind === "asked") {
    out("Baoboo gives active answers time to finish before restarting with the new settings.");
    return true;
  }
  if (a.kind === "busy") {
    out(RESTART_BUSY_TEXT);
    return false;
  }
  return (await d.systemctl!(["restart", SYSTEMD_UNIT])).code === 0;
}

async function reloadService(d: ServiceDeps): Promise<boolean> {
  if (d.platform === "darwin") {
    const target = `gui/${d.uid}`;
    await d.launchctl(["bootout", `${target}/${labelOf(d)}`]);
    return (await d.launchctl(["bootstrap", target, plistPath(d.userHome, labelOf(d))])).code === 0;
  }
  if (d.platform === "linux" && d.systemctl) {
    await d.systemctl(["daemon-reload"]);
    return (await d.systemctl(["restart", SYSTEMD_UNIT])).code === 0;
  }
  return false;
}

export function pathDirsMissing(have: string | undefined, want: string | undefined): string[] {
  const h = new Set((have ?? "").split(":").filter(Boolean));
  return (want ?? "").split(":").filter((x) => x && path.isAbsolute(x) && !h.has(x));
}

export async function refreshServicePath(o: {
  deps: ServiceDeps;
  env: NodeJS.ProcessEnv;
  home: string;
  out: (l: string) => void;
}): Promise<"unchanged" | "refreshed" | "failed"> {
  const d = o.deps;
  const svc = installedService(d, o.env);
  if (!svc) return "unchanged";
  const envMap = new Map(svc.shape.env);
  const had = envMap.get("PATH");
  const wantPath = servicePath(o.env.PATH);
  const missing = pathDirsMissing(had, wantPath);
  const [node, script] = svc.shape.args;
  const home = envMap.get("BAOBOO_HOME");
  if (missing.length === 0 || !node || !script || !home) return "unchanged";
  const merged = [
    ...new Set(
      [...(wantPath ?? "").split(":"), ...(had ?? "").split(":")].filter(
        (x) => x && path.isAbsolute(x),
      ),
    ),
  ].join(":");
  const input: PlistInput = {
    label: labelOf(d),
    node,
    script,
    home,
    path: merged,
    server: envMap.get("BAOBOO_SERVER"),
    extraEnv: svc.shape.env.filter(
      ([k]) =>
        !["BAOBOO_HOME", "PATH", "BAOBOO_SERVER", "BAOBOO_NO_UPDATE_CHECK", SERVICE_ENV].includes(
          k,
        ),
    ),
  };
  try {
    writeServiceFile(svc.file, svc.kind === "plist" ? buildPlist(input) : buildUnit(input));
  } catch {
    return "unchanged";
  }
  if (d.platform === "darwin") {
    const r = await replaceLaunchAgent(
      d,
      o.home,
      `gui/${d.uid}`,
      svc.file,
      labelOf(d),
      o.out,
      true,
    );
    return r === "ok" ? "refreshed" : "failed";
  }
  if (d.platform === "linux" && d.systemctl) {
    await d.systemctl(["daemon-reload"]);
    return (await drainThenRestart(d, o.home, o.out)) ? "refreshed" : "failed";
  }
  return "unchanged";
}

export const KEPT_FOR_LOGIN =
  "It is kept, so Baoboo starts again the next time you log in on the Mac's own screen; until then your AI is offline.";

export const LAUNCHD_GONE_MS = 30_000;
const LAUNCHD_POLL_MS = 250;
const BOOTSTRAP_TRIES = 5;

async function replaceLaunchAgent(
  d: ServiceDeps,
  home: string,
  target: string,
  file: string,
  label: string,
  out: (l: string) => void,
  hadOne = false,
  failedDetail?: (detail: string) => void,
): Promise<"ok" | "failed" | "no_screen"> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const job = `${target}/${label}`;
  const loaded = async (): Promise<boolean> => (await d.launchctl(["print", job])).code === 0;
  if (await loaded()) {
    const lock = path.join(home, "runner.lock");
    const a = await askRunnerRestart(home, { sleep });
    if (a.kind === "busy") {
      out(RESTART_BUSY_TEXT);
      return "failed";
    }
    {
      const asked: LockInfo | undefined = a.kind === "asked" ? a.holder : undefined;
      if (asked) {
        out("Baoboo gives active answers time to finish before restarting with the new settings.");
        const end = Date.now() + (d.drainWaitMs ?? drainWaitMs);
        let next = Date.now() + 15_000;
        while (!oldCopyGone(asked, lock)) {
          if (Date.now() > end) {
            out(
              "Baoboo is still finishing what an AI is working on, so it was not replaced. It keeps running with the old settings. Later, run this again:\n  baoboo service install",
            );
            return "failed";
          }
          if (Date.now() > next) {
            out("…still finishing what an AI is working on.");
            next = Date.now() + 15_000;
          }
          await sleep(500);
        }
      }
    }
    await d.launchctl(["bootout", job]);
    let gone = false;
    for (let t = 0; t <= LAUNCHD_GONE_MS; t += LAUNCHD_POLL_MS) {
      if (!(await loaded())) {
        gone = true;
        break;
      }
      await sleep(LAUNCHD_POLL_MS);
    }
    if (!gone) {
      out(
        `The new login item file is written (${file}), but the running copy did not stop within ${LAUNCHD_GONE_MS / 1000} s, so it was not replaced. In a moment, run this again:\n  baoboo service install`,
      );
      return "failed";
    }
  }
  let last = "";
  for (let i = 0; i < BOOTSTRAP_TRIES; i++) {
    if (i > 0) await sleep(1000 * i);
    const r = await d.launchctl(["bootstrap", target, file]);
    if (r.code === 0) return "ok";
    last = r.out.trim();
    if (noScreen(r)) {
      if (hadOne) {
        out(`${NO_SCREEN_KEPT_LINE} ${KEPT_FOR_LOGIN} To start it sooner, ${NO_SCREEN_FIX}`);
        return "no_screen";
      }
      fs.rmSync(file, { force: true });
      out(`${NO_SCREEN_LINE} The login item was removed again. To fix it, ${NO_SCREEN_FIX}`);
      return "no_screen";
    }
  }
  if (last) failedDetail?.(last);
  if (hadOne) {
    out(
      `Your Mac could not start the updated login item just now. ${KEPT_FOR_LOGIN} To start it now, run:\n  baoboo service install\nDetails: ${last || "no answer"}`,
    );
    return "failed";
  }
  fs.rmSync(file, { force: true });
  out(
    `Your Mac could not load the login item, so it was removed again. Baoboo is not running now and won't start when you log in. In a moment, run this again:\n  baoboo service install\nDetails: ${last || "no answer"}`,
  );
  return "failed";
}


export const SERVICE_CONSENT =
  "Baoboo will start in the background when you log in, so your AI can answer while you're away. To turn this off, run:\n  baoboo service uninstall";

export type ServiceState =
  | "starts"
  | "absent"
  | "not_loaded"
  | "other_copy"
  | "foreign"
  | "program_missing"
  | "old_one_ai"
  | "stale"
  | "config_unread"
  | "gave_up"
  | "no_linger"
  | "unknown"
  | "unsupported"
  | "no_screen";

export interface ServiceCheck {
  state: ServiceState;
  file?: string;
  detail?: string;
}

type FileRead =
  | { kind: "none" }
  | { kind: "foreign"; file: string }
  | { kind: "ours"; file: string; text: string; shape: ServiceFileShape };

export function readServiceFile(file: string, kind: "plist" | "unit", label: string): FileRead {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return { kind: "none" };
  }
  if (!st.isFile()) return { kind: "foreign", file };
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { kind: "foreign", file };
  }
  const shape = kind === "plist" ? parsePlist(text) : parseUnit(text);
  const ours =
    !!shape &&
    shape.args[2] === "run" &&
    shape.env.some(([k]) => k === "BAOBOO_HOME") &&
    (kind === "plist"
      ? !/<key>Program<\/key>/.test(text) &&
        /<key>Label<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1] === label
      : /^Description=Baoboo/m.test(text));
  return ours ? { kind: "ours", file, text, shape: shape! } : { kind: "foreign", file };
}

function writeServiceFile(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o644, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const foreignSentence = (file: string): string =>
  `A login item at ${file} was not made by Baoboo, so it was left as it is and Baoboo does not start when you log in. To use Baoboo's own instead, move that file to your Desktop and turn Baoboo's on:\n  ${moveAside(file)}\n  baoboo service install`;
const moveAside = (file: string): string =>
  `mkdir -p ~/Desktop && mv ${shellQuoted(file)} ~/Desktop/`;

export function sudoRefusal(
  d: Pick<ServiceDeps, "uid">,
  env: NodeJS.ProcessEnv,
): string | undefined {
  return d.uid === 0 && (env.SUDO_UID || env.SUDO_USER)
    ? "Run this without sudo. Baoboo runs as you, and anything made with sudo would belong to the administrator instead."
    : undefined;
}

const choiceFile = (home: string): string => path.join(home, "service-choice.json");

export function readServiceChoice(home: string): "on" | "off" | undefined {
  try {
    const c = (JSON.parse(fs.readFileSync(choiceFile(home), "utf8")) as { choice?: unknown })
      .choice;
    return c === "on" || c === "off" ? c : undefined;
  } catch {
    return undefined;
  }
}

export function rememberServiceChoice(home: string, choice: "on" | "off"): void {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  writeServiceFile(
    choiceFile(home),
    JSON.stringify({ v: 1, choice, at: new Date().toISOString() }) + "\n",
  );
}

async function managerUnitPath(d: ServiceDeps, env: NodeJS.ProcessEnv): Promise<string> {
  const r = d.systemctl ? await d.systemctl(["show-environment"]) : { code: 1, out: "" };
  if (r.code !== 0) return unitPath(d.userHome, d.env ?? env);
  const xdg = /^XDG_CONFIG_HOME=(.*)$/m.exec(r.out)?.[1];
  return unitPath(d.userHome, xdg ? { XDG_CONFIG_HOME: xdg } : {});
}

const exists = (p: string): boolean => {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
};

function ownership(shape: ServiceFileShape, self: string, home: string): ServiceCheck | undefined {
  const [node = "", script = ""] = shape.args;
  const svcHome = new Map(shape.env).get("BAOBOO_HOME") ?? "";
  if (!sameFile(svcHome, home)) return { state: "other_copy", detail: svcHome };
  if (exists(script) && !sameFile(script, self)) return { state: "other_copy", detail: script };
  if (!exists(node)) return { state: "program_missing", detail: node };
  if (!exists(script)) return { state: "program_missing", detail: script };
  if (namedAgent(shape) !== undefined) return { state: "old_one_ai" };
  return undefined;
}

export async function checkLoginService(o: {
  home: string;
  deps?: ServiceDeps;
  env?: NodeJS.ProcessEnv;
  self?: string;
}): Promise<ServiceCheck> {
  const d = o.deps ?? realServiceDeps();
  const env = o.env ?? process.env;
  const self = o.self ?? selfEntry(env) ?? "";
  try {
    if (d.platform === "darwin") return await checkMac(d, self, o.home);
    if (d.platform === "linux") return await checkLinux(d, env, self, o.home);
    return { state: "unsupported" };
  } catch (e) {
    return { state: "unknown", detail: (e as Error).message };
  }
}

async function checkMac(d: ServiceDeps, self: string, home: string): Promise<ServiceCheck> {
  const label = labelOf(d);
  const f = readServiceFile(plistPath(d.userHome, label), "plist", label);
  if (f.kind === "none") return { state: "absent" };
  if (f.kind === "foreign") return { state: "foreign", file: f.file };
  const own = ownership(f.shape, self, home);
  if (own) return { ...own, file: f.file };
  const r = await d.launchctl(["print", `gui/${d.uid}/${label}`]);
  if (noScreen(r)) return { state: "no_screen", file: f.file };
  if (r.code === 113 || /could not find service/i.test(r.out))
    return { state: "not_loaded", file: f.file };
  if (r.code !== 0)
    return { state: "unknown", file: f.file, detail: r.out.trim() || `code ${r.code}` };
  const loadedFrom = /^\s*path = (.*)$/m.exec(r.out)?.[1]?.trim();
  if (loadedFrom && !sameFile(loadedFrom, f.file)) return { state: "other_copy", file: loadedFrom };
  const args = /arguments = \{([\s\S]*?)\}/.exec(r.out)?.[1];
  if (args !== undefined) {
    const loaded = args
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (loaded.join("\0") !== f.shape.args.join("\0")) return { state: "stale", file: f.file };
  }
  return { state: "starts", file: f.file };
}

async function checkLinux(
  d: ServiceDeps,
  env: NodeJS.ProcessEnv,
  self: string,
  home: string,
): Promise<ServiceCheck> {
  const shell = unitPath(d.userHome, d.env ?? env);
  const ctl = d.systemctl;
  const session =
    !!ctl && !!(d.env ?? env).XDG_RUNTIME_DIR && (await ctl(["show-environment"])).code === 0;
  if (!session) {
    return readServiceFile(shell, "unit", labelOf(d)).kind === "none"
      ? { state: "absent" }
      : { state: "unknown", file: shell, detail: "Linux's service manager is not running here" };
  }
  const file = await managerUnitPath(d, env);
  const f = readServiceFile(file, "unit", labelOf(d));
  if (f.kind === "none")
    return file !== shell && readServiceFile(shell, "unit", labelOf(d)).kind !== "none"
      ? { state: "config_unread", file: shell }
      : { state: "absent" };
  if (f.kind === "foreign") return { state: "foreign", file: f.file };
  const own = ownership(f.shape, self, home);
  if (own) return { ...own, file: f.file };
  const r = await ctl!([
    "show",
    SYSTEMD_UNIT,
    "-p",
    "LoadState",
    "-p",
    "UnitFileState",
    "-p",
    "NeedDaemonReload",
    "-p",
    "FragmentPath",
    "-p",
    "ActiveState",
    "-p",
    "Result",
  ]);
  if (r.code !== 0) return { state: "unknown", file, detail: r.out.trim() || `code ${r.code}` };
  const prop = (k: string): string => new RegExp(`^${k}=(.*)$`, "m").exec(r.out)?.[1]?.trim() ?? "";
  const frag = prop("FragmentPath");
  if (frag && !sameFile(frag, file)) return { state: "other_copy", file: frag };
  if (prop("LoadState") !== "loaded" || prop("UnitFileState") !== "enabled")
    return { state: "not_loaded", file, detail: prop("UnitFileState") || prop("LoadState") };
  if (prop("NeedDaemonReload") === "yes") return { state: "stale", file };
  if (prop("ActiveState") === "failed" && prop("Result") === "start-limit-hit")
    return { state: "gave_up", file };
  const e = d.env ?? env;
  if (!e.DISPLAY && !e.WAYLAND_DISPLAY && d.loginctl) {
    const who = e.USER || e.LOGNAME || String(d.uid);
    const l = await d.loginctl(["show-user", who, "-p", "Linger"]);
    if (l.code === 0 && /^Linger=no$/m.test(l.out)) return { state: "no_linger", file };
  }
  return { state: "starts", file };
}

export type ProgramState = ServiceState | "terminal" | "desktop" | "not_installed";

export function programStatus(
  c: ServiceCheck,
  runningBy: "service" | "run" | "desktop" | undefined,
  platform: NodeJS.Platform,
): { state: ProgramState; line: string; fix?: string } {
  const fix =
    platform === "darwin" || platform === "linux" ? "baoboo service install" : "baoboo run";
  const f = c.file ?? "the login item";
  switch (c.state) {
    case "starts":
      return { state: "starts", line: "Starts when you log in." };
    case "no_linger":
      return {
        state: "no_linger",
        line: "Starts when you log in, but stops when you log out, and after a restart it stays off until you log in again.",
        fix: "loginctl enable-linger $USER",
      };
    case "gave_up":
      return {
        state: "gave_up",
        line: "Baoboo's background job crashed several times, so your computer stopped restarting it. Your AIs are offline.",
        fix: `systemctl --user reset-failed ${SYSTEMD_UNIT} && systemctl --user restart ${SYSTEMD_UNIT}`,
      };
    case "not_loaded":
      return {
        state: "not_loaded",
        line: "Set to start when you log in, but your computer has not loaded it, so Baoboo is not running from it now.",
        fix,
      };
    case "other_copy":
      return {
        state: "other_copy",
        line: `The login item (${f}) starts another copy of Baoboo or another data folder, not this one.`,
        fix,
      };
    case "foreign":
      return {
        state: "foreign",
        line: `A login item at ${f} was not made by Baoboo, so Baoboo leaves it alone and does not start when you log in.`,
        fix: c.file
          ? `Move that file to your Desktop, then turn Baoboo's on, by running:\n  ${moveAside(c.file)}\n  baoboo service install`
          : "Remove that file, then run:\n  baoboo service install",
      };
    case "program_missing":
      return {
        state: "program_missing",
        line: `The login item points at a program that is no longer there (${c.detail ?? "?"}), so it will not start.`,
        fix,
      };
    case "old_one_ai":
      return {
        state: "old_one_ai",
        line: "The login item was made by an older version and starts only one AI.",
        fix,
      };
    case "stale":
      return {
        state: "stale",
        line: "The login item was updated, but the system still runs the older one.",
        fix,
      };
    case "config_unread":
      return {
        state: "config_unread",
        line: `The login item is in a folder the system does not read (${f}), so it will not start.`,
        fix,
      };
    case "no_screen":
      return {
        state: "no_screen",
        line: "Baoboo's login item is there, but you are not logged in on this Mac's own screen right now (SSH or the background), so macOS can't say from here whether it runs. It is loaded the next time you log in on the Mac's own screen.",
        fix: NO_SCREEN_FIX,
      };
    case "unknown":
      return {
        state: "unknown",
        line: `Can't tell whether Baoboo starts when you log in (${c.detail ?? "no answer"}).`,
        fix,
      };
    case "absent":
    case "unsupported":
      if (runningBy === "desktop")
        return {
          state: "desktop",
          line: "Running in the Baoboo desktop app. It starts by itself when you log in only if Launch at login is on in its menu.",
          fix,
        };
      if (runningBy)
        return {
          state: "terminal",
          line: "Running in a terminal window. It stops when you close it.",
          fix,
        };
      return {
        state: "not_installed",
        line: "Not set to start when you log in. Your AI can only answer while Baoboo runs (in a terminal or in the Baoboo app).",
        fix,
      };
  }
}

export type LoginServiceResult =
  | "installed"
  | "already"
  | "repaired"
  | "migrated"
  | "declined"
  | "other_copy"
  | "foreign"
  | "refused"
  | "unsupported"
  | "failed";

export const SERVICE_ONLINE: readonly LoginServiceResult[] = [
  "installed",
  "already",
  "repaired",
  "migrated",
];

export async function installLoginService(o: {
  home: string;
  out?: (l: string) => void;
  notice?: (l: string) => void;
  deps?: ServiceDeps;
  env?: NodeJS.ProcessEnv;
  argv1?: string;
  refusal?: (reason: ServiceRefusal) => void;
}): Promise<LoginServiceResult> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const d = o.deps ?? realServiceDeps();
  const env = o.env ?? process.env;
  const reject = (r: ServiceRefusal): LoginServiceResult => {
    o.refusal?.(r);
    return r === "no_screen" || r === "unknown" || r === "gave_up" ? "failed" : r;
  };
  if (d.platform !== "darwin" && d.platform !== "linux") return reject("unsupported");
  const no = sudoRefusal(d, env);
  if (no) {
    out(no);
    return reject("refused");
  }
  if (readServiceChoice(o.home) === "off") {
    out(
      "Baoboo won't start by itself when you log in. To change that, run:\n  baoboo service install",
    );
    return reject("declined");
  }
  const self = o.argv1 ?? selfEntry(env) ?? "";
  const check = (): Promise<ServiceCheck> =>
    checkLoginService({ home: o.home, deps: d, env, self });
  const notice = o.notice ?? out;
  const say = (c: ServiceCheck, to: (l: string) => void = out): void => {
    const p = programStatus(c, undefined, d.platform);
    to(p.fix ? `${p.line} To fix: ${p.fix}` : p.line);
  };
  const before = await check();
  if (d.platform === "linux" && before.state === "absent" && !(await systemdUsable(d, env))) {
    notice(NO_SYSTEMD);
    return reject("unsupported");
  }
  if (before.state === "starts" || before.state === "no_linger") {
    const r = await refreshServicePath({ deps: d, env, home: o.home, out });
    if (r === "failed") {
      say(await check());
      return "failed";
    }
    out(
      r === "refreshed"
        ? "Baoboo already starts in the background when you log in. It now also finds the programs this terminal finds (such as Claude Code)."
        : "Baoboo already starts in the background when you log in.",
    );
    if (before.state === "no_linger") say(before, notice);
    return r === "refreshed" ? "repaired" : "already";
  }
  switch (before.state) {
    case "foreign":
    case "other_copy":
    case "unknown":
    case "unsupported":
    case "no_screen":
    case "gave_up":
      say(before);
      return reject(before.state);
    default:
      break;
  }
  const said: string[] = [];
  let refused: ServiceRefusal = "failed";
  if (before.state === "old_one_ai") {
    const mig = migrateInstalledService({ deps: d, env, selfScript: self });
    if (mig.migrated) await reloadService(d);
  } else if (before.state === "stale") {
    await reloadService(d);
  } else {
    try {
      await serviceCommand({
        sub: "install",
        home: o.home,
        env,
        argv1: self,
        deps: d,
        out: (l) => said.push(l),
        sameHomeOnly: true,
        refusal: (r) => {
          refused = r;
        },
      });
    } catch (e) {
      if ((e as Error).name === "RealHomeWriteError") throw e;
      said.push(`Could not write the login item: ${(e as Error).message}`);
    }
  }
  const after = await check();
  if (after.state === "starts" || after.state === "no_linger") {
    if (before.state === "old_one_ai" || before.state === "stale")
      out(
        "Baoboo already starts in the background when you log in. Its background job serves all AIs on this computer.",
      );
    else out(SERVICE_CONSENT);
    if (after.state === "no_linger") say(after, notice);
    return before.state === "absent"
      ? "installed"
      : before.state === "old_one_ai"
        ? "migrated"
        : "repaired";
  }
  for (const l of said) if (!l.startsWith("Logs:") && !l.startsWith("Remove it")) out(l);
  say(after);
  return reject(
    after.state === "no_screen" ||
      after.state === "unknown" ||
      after.state === "gave_up" ||
      after.state === "foreign" ||
      after.state === "other_copy"
      ? after.state
      : refused,
  );
}

export function oldCopyGone(old: LockInfo, lockFile: string): boolean {
  if (!(old.pid > 0)) return readLock(lockFile) === undefined;
  try {
    process.kill(old.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return true;
  }
  const now = readLock(lockFile);
  return !now || now.pid !== old.pid || now.since !== old.since;
}

const drainWaitMs = 45 * 60_000;

export async function serviceStartNotice(o: {
  home: string;
  deps?: ServiceDeps;
  env?: NodeJS.ProcessEnv;
}): Promise<string | undefined> {
  const c = await checkLoginService(o);
  if (c.state !== "stale" && c.state !== "old_one_ai") return undefined;
  const p = programStatus(c, undefined, (o.deps ?? realServiceDeps()).platform);
  return `${p.line} To fix: ${p.fix}`;
}


export type ServicePointState =
  | "absent"
  | "unchanged"
  | "rewritten"
  | "foreign"
  | "other_copy";

export interface ServicePoint {
  state: ServicePointState;
  file?: string;
  fingerprint?: string;
}

export function pointServiceAtThisProgram(o: {
  deps: ServiceDeps;
  env: NodeJS.ProcessEnv;
  home: string;
  self: { node: string; script: string };
  dryRun?: boolean;
}): ServicePoint {
  const d = o.deps;
  const kind = d.platform === "darwin" ? "plist" : d.platform === "linux" ? "unit" : undefined;
  const file = serviceFileOf(d, o.env);
  if (!kind || !file) return { state: "absent" };
  const f = readServiceFile(file, kind, labelOf(d));
  if (f.kind === "none") {
    try {
      fs.lstatSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
      throw e;
    }
    return { state: "foreign", file, fingerprint: "unreadable" };
  }
  if (f.kind === "foreign") return { state: "foreign", file, fingerprint: fingerprintOf(file) };
  const own = ownership(f.shape, o.self.script, o.home);
  if (own?.state === "other_copy") return { state: "other_copy", file };
  const fromImage = LOGIN_ITEM_FROM_IMAGE(o.self.node, o.self.script);
  if (fromImage) throw new Error(fromImage);
  const envMap = new Map(f.shape.env);
  const input: PlistInput = {
    label: labelOf(d),
    node: o.self.node,
    script: o.self.script,
    home: envMap.get("BAOBOO_HOME")!,
    path: envMap.get("PATH"),
    server: envMap.get("BAOBOO_SERVER"),
    extraEnv: f.shape.env.filter(
      ([k]) =>
        !["BAOBOO_HOME", "PATH", "BAOBOO_SERVER", "BAOBOO_NO_UPDATE_CHECK", SERVICE_ENV].includes(
          k,
        ),
    ),
  };
  const want = kind === "plist" ? buildPlist(input) : buildUnit(input);
  if (want === f.text) return { state: "unchanged", file };
  if (o.dryRun) return { state: "rewritten", file };
  writeServiceFile(file, want);
  const back = readServiceFile(file, kind, labelOf(d));
  if (back.kind !== "ours" || back.text !== want)
    throw new Error(
      "Baoboo couldn't update its login item: what was saved isn't what Baoboo wrote. To write it fresh, run:\n  baoboo service install",
    );
  return { state: "rewritten", file };
}

function fingerprintOf(file: string): string {
  try {
    const st = fs.lstatSync(file);
    const body = st.isSymbolicLink()
      ? `link:${fs.readlinkSync(file)}`
      : fs.readFileSync(file, "utf8");
    return `${st.isSymbolicLink() ? "l" : "f"}:${Buffer.from(body)
      .reduce((h, b) => (h * 31 + b) >>> 0, 7)
      .toString(16)}:${body.length}`;
  } catch {
    return "unreadable";
  }
}

export function serviceFileOf(
  d: Pick<ServiceDeps, "platform" | "userHome" | "env" | "label">,
  env: NodeJS.ProcessEnv,
): string | undefined {
  return d.platform === "darwin"
    ? plistPath(d.userHome, d.label ?? SERVICE_LABEL)
    : d.platform === "linux"
      ? unitPath(d.userHome, d.env ?? env)
      : undefined;
}

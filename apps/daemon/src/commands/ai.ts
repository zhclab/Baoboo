// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CONNECT_SAME_AI } from "../core/reconnect.js";
import { aiRunState, engineLockOf, readBackground, type RunView } from "./status-background.js";
import { failedText } from "../core/cli-error.js";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { formatBaobooId, type DeviceHostReport } from "@baoboo/protocol";
import { type AgentHostFinding, findAgentHost } from "../core/agent-host.js";
import { buildAgentContext } from "../core/agent-context.js";
import {
  agentHost,
  aiAreaOf,
  AmbiguousPublicAiError,
  areaProblem,
  ConfigError,
  ConfigStore,
  desiredOf,
  selectAgent,
  strictRealpath,
  withHost,
  type AgentConfig,
  type Config,
} from "../core/config.js";
import {
  PROTECTED_LOCATION_TEMPLATES,
  expandHome,
  userHome as realUserHome,
  whichExecutable,
} from "../core/host-paths.js";
import { execFile } from "../core/host-spawn.js";
import { openUrlCommand } from "../core/platform.js";
import { spawn } from "../core/host-spawn.js";
import { errorMessage } from "../core/util.js";
import { getAdapter } from "../adapters/registry.js";
import { isUnsafeWorkdir } from "../session-bind/workdir.js";
import { macFolderNote } from "../tasks/mac-folder-note.js";
import { stateFile } from "../core/supervisor.js";
import { pairStartCommand } from "./pair.js";
import { logoutCommand } from "./logout.js";
import { approvalUrl, SECOND_AI_NOTICE } from "./setup.js";
import { daemonPids } from "./roster.js";
import { serverUrl } from "../core/config.js";
import { locateHostConfig } from "../core/host-config.js";
import { escapesUp } from "../core/paths.js";

export const AI_USAGE = `baoboo ai - your AIs on this computer

  baoboo ai list [--json]                         every AI here: its program, whether it runs, its folder
  baoboo ai add [--name NAME]                     connect one more AI (you approve it in the Baoboo app)
  baoboo ai set <Baoboo ID> [--host PROGRAM] [--model MODEL] [--folder PATH] [--answers-at-once N]
                                                  not in this version yet (see below): which program it runs in, its
                                                  model, its project folder, and how many answers it works on at once
  baoboo ai stop <Baoboo ID> | start <Baoboo ID>  not in this version yet (see below): stop it here, or start it again
  baoboo ai remove <Baoboo ID>                    remove it from this computer
  baoboo ai rename <Baoboo ID> <name>             says where to change its name

set, stop and start need your click in a Baoboo window on this computer. This version can't show that window yet, so they
change nothing for now. If an AI here was stopped and you want it back, remove it here, then
choose Connect another computer under its Settings in the Baoboo app.
Run commands that change an AI from a Terminal window you opened yourself.
To list your AIs, run:
  baoboo ai list
To choose who may use an AI (on a Mac), run:
  baoboo allow`;

export const NEEDS_WINDOW =
  "Changing an AI on this computer needs your click in a Baoboo window, and this version of Baoboo can't show that window yet. Nothing was changed. To stop an AI now, open it in the Baoboo app and choose Stop this AI. To use an AI that was stopped here again, remove it from this computer:\n  baoboo ai remove <Baoboo ID>\nThen " +
  CONNECT_SAME_AI;
const NOT_AVAILABLE_YET =
  " Changing an AI here is not available yet, so trying again won't change it either.";
export const NOT_AVAILABLE_EXIT = 3;

export const INSIDE_AI_SESSION =
  "Run commands that change an AI from a Terminal window you opened yourself. Nothing was changed. To list your AIs, run:\n  baoboo ai list";

export interface AiDeps {
  guard: (env: NodeJS.ProcessEnv) => AgentHostFinding | undefined;
  which: (bin: string) => string | undefined;
  version: (bin: string) => Promise<string | undefined>;
  pair: (o: {
    home: string;
    aiName?: string;
    out: (l: string) => void;
    onCode: (i: { code: string }) => void;
  }) => Promise<unknown>;
  openUrl: (url: string) => void;
  report: (home: string, agent: AgentConfig) => Promise<boolean>;
  confirm?: (what: string) => Promise<"allow" | "deny" | "unavailable">;
  remove: (home: string, id: string, out: (l: string) => void) => Promise<string[]>;
  userHome?: () => string;
  platform?: NodeJS.Platform;
  modelList?: (host: string, env: NodeJS.ProcessEnv) => string[] | undefined;
}

export function codexModelSlugs(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  try {
    const j = JSON.parse(raw) as { models?: Array<{ slug?: unknown }> };
    if (!Array.isArray(j.models)) return undefined;
    const slugs = j.models.map((x) => x.slug).filter((x): x is string => typeof x === "string");
    return slugs.length > 0 ? slugs : undefined;
  } catch {
    return undefined;
  }
}

export function realModelList(host: string, env: NodeJS.ProcessEnv): string[] | undefined {
  if (host !== "codex") return undefined;
  try {
    const cfgFile = locateHostConfig("codex", { env }).file;
    return codexModelSlugs(
      fs.readFileSync(path.join(path.dirname(cfgFile), "models_cache.json"), "utf8"),
    );
  } catch {
    return undefined;
  }
}

const versionOf = (s: string): string | undefined =>
  /\b(\d+\.\d+\.\d+(?:[.+-][0-9A-Za-z.-]{1,32})?)\b/.exec(s)?.[1];

export function realAiDeps(home: string, env: NodeJS.ProcessEnv): AiDeps {
  return {
    modelList: realModelList,
    guard: (e) => findAgentHost({ env: e, daemonPids: daemonPids(home) }),
    which: (bin) =>
      bin.includes("/") ? (fs.existsSync(bin) ? bin : undefined) : whichExecutable(bin, env),
    version: (bin) =>
      new Promise((resolve) => {
        try {
          execFile(bin, ["--version"], { timeout: 8000, env }, (err, stdout) =>
            resolve(err ? undefined : versionOf(String(stdout))),
          );
        } catch {
          resolve(undefined);
        }
      }),
    pair: (o) =>
      pairStartCommand({
        home: o.home,
        aiName: o.aiName,
        out: o.out,
        onCode: o.onCode,
        env,
      }),
    openUrl: (url) => {
      if (env.BAOBOO_NO_OPEN === "1" || env.SSH_CONNECTION || env.SSH_TTY) return;
      const oc = openUrlCommand(url);
      if (!oc) return;
      const p = spawn(oc.cmd, oc.args, { stdio: "ignore", detached: true });
      p.on("error", () => undefined);
      p.unref();
    },
    report: (h, agent) => reportHost(h, agent, { env }),
    confirm: async () => "unavailable",
    remove: (h, id, out) => logoutCommand({ home: h, agent: id, out, env }),
  };
}


const BUILT_IN: Record<string, { title: string; bin: (env: NodeJS.ProcessEnv) => string }> = {
  "claude-code": { title: "Claude Code", bin: (env) => env.BAOBOO_CLAUDE_BIN || "claude" },
  codex: { title: "Codex", bin: (env) => env.BAOBOO_CODEX_BIN || "codex" },
};

export function hostTitle(host: string, cfg?: Pick<Config, "adapters">): string {
  if (BUILT_IN[host]) return BUILT_IN[host].title;
  if (host.startsWith("app:")) return host.slice(4);
  return (cfg && getAdapter(host, cfg)?.spec.title) || host;
}

export function hostBinaryFor(
  host: string,
  agent: AgentConfig,
  cfg: Pick<Config, "adapters">,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (agent.cli_bin && agentHost(agent) === host) return agent.cli_bin;
  if (BUILT_IN[host]) return BUILT_IN[host].bin(env);
  const a = getAdapter(host, cfg);
  if (!a) return undefined;
  const name = host.toUpperCase().replace(/-/g, "_");
  return env[`BAOBOO_${name}_BIN`] || a.spec.bin;
}

const platformOf = (p: NodeJS.Platform): DeviceHostReport["platform"] =>
  p === "darwin" || p === "linux" || p === "win32" ? p : "other";

export async function reportHost(
  home: string,
  agent: AgentConfig,
  o: {
    env?: NodeJS.ProcessEnv;
    which?: (bin: string) => string | undefined;
    version?: (bin: string) => Promise<string | undefined>;
    platform?: NodeJS.Platform;
  } = {},
): Promise<boolean> {
  const env = o.env ?? process.env;
  const host = agentHost(agent);
  if (!/^[a-z0-9][a-z0-9_-]{0,47}(:[a-z0-9][a-z0-9_-]{0,47})?$/.test(host)) return false;
  let cfg: Config;
  try {
    cfg = new ConfigStore(home).load();
  } catch {
    return false;
  }
  const bin = host.startsWith("app:") ? undefined : hostBinaryFor(host, agent, cfg, env);
  const deps = realAiDeps(home, env);
  const found = bin ? (o.which ?? deps.which)(bin) : undefined;
  const version = found ? await (o.version ?? deps.version)(found) : undefined;
  const body: DeviceHostReport = {
    v: 1,
    host,
    host_version: version ?? null,
    platform: platformOf(o.platform ?? process.platform),
  };
  let ctx: ReturnType<typeof buildAgentContext> | undefined;
  try {
    ctx = buildAgentContext(home, agent, { logName: "ai", stderr: false, env });
    await ctx.api.request("PUT", "/v1/agents/devices/self/host", { body, maxRetries: 1 });
    return true;
  } catch {
    return false;
  } finally {
    ctx?.close();
  }
}


const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/;

const isInsideOrSelf = (child: string, root: string): boolean => {
  const rel = path.relative(root, child);
  return rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel));
};

function folderProblem(
  folder: string,
  o: { home: string; userHome: string; cfg: Config; agent: AgentConfig },
): { why?: string; real?: string } {
  const p = path.resolve(expandHome(folder, o.userHome));
  const real = strictRealpath(p);
  if (real === undefined) return { why: `${folder} cannot be opened` };
  let st: fs.Stats;
  try {
    st = fs.statSync(real);
  } catch {
    return { why: `${folder} does not exist` };
  }
  if (!st.isDirectory()) return { why: `${folder} is not a folder` };
  if (isUnsafeWorkdir(real, o.userHome))
    return {
      why: `${folder} is your home folder, the top of the disk, or a folder that holds your home folder`,
    };
  const homeReal = strictRealpath(o.userHome) ?? o.userHome;
  const baobooReal = strictRealpath(o.home) ?? o.home;
  const protectedPlaces = [
    baobooReal,
    ...PROTECTED_LOCATION_TEMPLATES.map((t) => path.join(homeReal, t.slice(2))),
  ];
  for (const prot of protectedPlaces)
    if (isInsideOrSelf(real, prot) || isInsideOrSelf(prot, real))
      return { why: `${folder} holds private settings or keys (${prot})` };
  const hit = areaProblem(aiAreaOf(o.cfg, o.agent), real);
  if (hit) return { why: `${folder} reaches the Baoboo work folders of your AIs (${hit})` };
  return { real };
}


export async function aiCommand(o: {
  home: string;
  argv: string[];
  out?: (l: string) => void;
  env?: NodeJS.ProcessEnv;
  deps?: AiDeps;
}): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const env = o.env ?? process.env;
  const d = o.deps ?? realAiDeps(o.home, env);
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(o.argv);
  } catch (e) {
    out(`${errorMessage(e)}.`);
    out(AI_USAGE);
    return 1;
  }
  const { sub, ids, values } = parsed;
  const store = new ConfigStore(o.home);
  try {
    if (sub === "list") return await list(store, out, values.json === true, o.home);
    if (sub === undefined || sub === "help") {
      out(AI_USAGE);
      return sub === undefined ? 1 : 0;
    }
    if (sub === "rename") {
      out(
        "An AI's name is changed by you in the Baoboo app: open the AI, then its settings. Friends see that name, so this computer cannot change it. Nothing was changed.",
      );
      return 1;
    }
    if (!["add", "set", "stop", "start", "remove"].includes(sub)) {
      out(`There is no "${sub}" here. These are the ones there are:`);
      out(AI_USAGE);
      return 1;
    }
    const f = d.guard(env);
    if (f) {
      out(
        f.why === "unknown"
          ? "Baoboo can't tell where this command was started from, so it changes nothing here. Run it in a terminal you opened yourself; if you already did, restart this computer and try again."
          : INSIDE_AI_SESSION,
      );
      return 1;
    }
    if (sub === "add") return await add(store, d, out, o.home, values.name, env);
    const cfg = store.load();
    const agent = pick(cfg, ids[0], out);
    if (!agent) return 1;
    const name = formatBaobooId(agent.handle);
    if (sub === "remove") {
      const removed = await d.remove(o.home, agent.handle, out);
      return removed.length > 0 ? 0 : 1;
    }
    if (sub === "stop" || sub === "start") {
      const desired = sub === "stop" ? "stopped" : "running";
      const ok = await confirmed(
        d,
        out,
        sub === "stop"
          ? `Stop Baoboo ID ${name} on this computer?`
          : `Start Baoboo ID ${name} again on this computer?`,
      );
      if (ok !== 0) return ok;
      store.update((c) => setRow(c, agent.device_id, (a) => ({ ...a, desired })));
      out(
        sub === "stop"
          ? `Stopped ${name} on this computer. It does not answer here now. To use it here again, remove it:\n  baoboo ai remove ${agent.handle}\nThen ${CONNECT_SAME_AI}`
          : `${name} starts again on this computer within a few seconds while Baoboo runs.`,
      );
      if (sub === "start")
        await d.report(
          o.home,
          store.load().agents.find((a) => a.device_id === agent.device_id)!,
        );
      return 0;
    }
    return await set(store, d, out, o.home, agent, values, env);
  } catch (e) {
    if (e instanceof ConfigError) {
      out(e.message);
      return 1;
    }
    throw e;
  }
}

async function confirmed(d: AiDeps, out: (l: string) => void, what: string): Promise<number> {
  const answer = d.confirm ? await d.confirm(what) : "unavailable";
  if (answer === "allow") return 0;
  out(answer === "deny" ? "Not allowed in the window. Nothing was changed." : NEEDS_WINDOW);
  return answer === "deny" ? 1 : NOT_AVAILABLE_EXIT;
}

function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      host: { type: "string" },
      model: { type: "string" },
      folder: { type: "string" },
      "answers-at-once": { type: "string" },
      name: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const [sub, ...ids] = positionals;
  return { sub, ids, values };
}

function setRow(cfg: Config, deviceId: string, fn: (a: AgentConfig) => AgentConfig): Config {
  const i = cfg.agents.findIndex((a) => a.device_id === deviceId);
  if (i < 0)
    throw new ConfigError("That AI was removed from this computer meanwhile. Nothing was changed.");
  cfg.agents[i] = fn(cfg.agents[i]!);
  return cfg;
}

function pick(
  cfg: Config,
  id: string | undefined,
  out: (l: string) => void,
): AgentConfig | undefined {
  if (cfg.agents.length === 0) {
    out("No AI is connected on this computer yet. To connect one, run:\n  baoboo setup");
    return undefined;
  }
  if (!id && cfg.agents.length > 1) {
    out(
      `Several AIs are connected (${cfg.agents.map((a) => formatBaobooId(a.handle)).join(", ")}): give the Baoboo ID of the one you mean.`,
    );
    return undefined;
  }
  try {
    return selectAgent(cfg, id);
  } catch (error) {
    if (error instanceof AmbiguousPublicAiError) throw error;
    out(
      `No AI with Baoboo ID ${id} is connected on this computer. To see the ones that are, run:\n  baoboo ai list`,
    );
    return undefined;
  }
}

interface StateFile {
  actual?: string;
}
function actualOf(home: string, deviceId: string): string | undefined {
  try {
    return (JSON.parse(fs.readFileSync(stateFile(home, deviceId), "utf8")) as StateFile).actual;
  } catch {
    return undefined;
  }
}

async function list(
  store: ConfigStore,
  out: (l: string) => void,
  json: boolean,
  home: string,
): Promise<number> {
  const cfg = store.load();
  const bg = cfg.agents.length > 0 ? await readBackground(home) : ({ kind: "none" } as const);
  const stateOf = (a: AgentConfig): RunView =>
    aiRunState(
      home,
      { device_id: a.device_id, handle: a.handle, desired: a.desired },
      bg,
      engineLockOf(home, a.device_id),
    );
  if (json) {
    out(
      JSON.stringify(
        cfg.agents.map((a) => ({
          baoboo_id: a.handle,
          actor_id: a.actor_id,
          device_id: a.device_id,
          host: agentHost(a),
          desired: desiredOf(a),
          state: stateOf(a).state,
          ...(actualOf(home, a.device_id) ? { actual: actualOf(home, a.device_id) } : {}),
          ...(a.workdir ? { folder: a.workdir } : {}),
          ...(a.model ? { model: a.model } : {}),
        })),
        null,
        2,
      ),
    );
    return 0;
  }
  if (cfg.agents.length === 0) {
    out("No AI is connected on this computer yet. To connect one, run:\n  baoboo setup");
    return 0;
  }
  for (const a of cfg.agents) {
    const state = stateOf(a).line;
    out(
      `${formatBaobooId(a.handle)}   ${hostTitle(agentHost(a), cfg)}${a.model ? ` (${a.model})` : ""}   ${state}   folder: ${a.workdir ?? "its own folder"}`,
    );
  }
  return 0;
}

async function add(
  store: ConfigStore,
  d: AiDeps,
  out: (l: string) => void,
  home: string,
  aiName: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const before = store.load().agents.length;
  try {
    await d.pair({
      home,
      ...(aiName ? { aiName } : {}),
      out,
      onCode: ({ code }) => {
        const url = approvalUrl(serverUrl(store.load(), env), env, code);
        out(
          `Open /pair in the Baoboo web app for this server. If you don't know its web address, ask the server operator. Enter ${code} and compare the check code before approving.`,
        );
        if (url) {
          out(
            `If the page doesn't open, open ${url}. Compare the check code there with the one above.`,
          );
          d.openUrl(url);
        }
      },
    });
  } catch (e) {
    out(failedText("Adding an AI did not finish.", e));
    return 1;
  }
  const after = store.load().agents;
  if (after.length > before) {
    if (after.length > 1) out(SECOND_AI_NOTICE);
    out("To see it, run:\n  baoboo ai list");
  }
  return 0;
}

async function set(
  store: ConfigStore,
  d: AiDeps,
  out: (l: string) => void,
  home: string,
  agent: AgentConfig,
  values: { host?: string; model?: string; folder?: string; "answers-at-once"?: string },
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const name = formatBaobooId(agent.handle);
  if (
    values.host === undefined &&
    values.model === undefined &&
    values.folder === undefined &&
    values["answers-at-once"] === undefined
  ) {
    out(`Say what to set: --host, --model, --folder or --answers-at-once.${NOT_AVAILABLE_YET}`);
    return 1;
  }
  let atOnce: number | undefined;
  if (values["answers-at-once"] !== undefined) {
    const t = values["answers-at-once"].trim();
    atOnce = /^\d{1,2}$/.test(t) ? Number(t) : NaN;
    if (!(atOnce >= 1 && atOnce <= 10)) {
      out("--answers-at-once takes a whole number from 1 to 10. Nothing was changed.");
      return 1;
    }
  }
  const cfg = store.load();
  const said: string[] = [];
  let host: string | undefined;
  if (values.host !== undefined) {
    const h = values.host.trim();
    const bin = /^[a-z0-9][a-z0-9_-]{0,47}$/.test(h)
      ? hostBinaryFor(h, { ...agent, cli_bin: undefined }, cfg, env)
      : undefined;
    if (!bin) {
      out(
        `Baoboo does not know a program called "${values.host}". Nothing was changed. Use claude-code or codex. To see every program it knows, run:\n  baoboo adapters list\n${NOT_AVAILABLE_YET.trim()}`,
      );
      return 1;
    }
    const found = d.which(bin);
    if (!found) {
      out(
        `Baoboo can't find ${hostTitle(h, cfg)} on this computer (looked for ${bin}). Install it first. Nothing was changed.${NOT_AVAILABLE_YET}`,
      );
      return 1;
    }
    const v = await d.version(found);
    if (!v) {
      out(
        `${hostTitle(h, cfg)} was found at ${found}, but it did not tell Baoboo its version. Nothing was changed. Open ${hostTitle(h, cfg)} once to check it works, or install it again.${NOT_AVAILABLE_YET}`,
      );
      return 1;
    }
    host = h;
    said.push(`runs in ${hostTitle(h, cfg)}`);
  }
  if (values.model !== undefined && !MODEL_RE.test(values.model)) {
    out(
      `"${values.model}" is not a model name. Nothing was changed. A model name is one word with no spaces, like the names your AI app lists.`,
    );
    return 1;
  }
  let clearModel = false;
  if (
    values.model === undefined &&
    host !== undefined &&
    host !== agentHost(agent) &&
    agent.model
  ) {
    clearModel = true;
    said.push(
      `goes back to ${hostTitle(host, cfg)}'s own default model (it no longer uses ${agent.model})`,
    );
  }
  const effHost = host ?? agentHost(agent);
  const list = values.model !== undefined ? d.modelList?.(effHost, env) : undefined;
  if (values.model !== undefined) {
    said.push(`uses the model ${values.model}`);
  }
  if (atOnce !== undefined)
    said.push(`works on up to ${atOnce} ${atOnce === 1 ? "answer" : "answers"} at once`);
  let folder: string | undefined;
  if (values.folder !== undefined) {
    const r = folderProblem(values.folder, {
      home,
      userHome: (d.userHome ?? realUserHome)(),
      cfg,
      agent,
    });
    if (r.why) {
      out(`That folder can't be this AI's project folder: ${r.why}. Nothing was changed.`);
      return 1;
    }
    folder = r.real;
    said.push(`works in ${folder}`);
  }
  const ok = await confirmed(
    d,
    out,
    `Change Baoboo ID ${name} on this computer: it ${said.join(", ")}?`,
  );
  if (ok !== 0) return ok;
  const next = store.update((c) =>
    setRow(c, agent.device_id, (a) => {
      let row = host ? withHost(a, host) : a;
      if (host) delete row.cli_bin;
      if (values.model !== undefined) row = { ...row, model: values.model };
      else if (clearModel) delete row.model;
      if (folder !== undefined) row = { ...row, workdir: folder };
      if (atOnce !== undefined) row = { ...row, ask_concurrent: atOnce };
      return row;
    }),
  );
  out(`${name} now ${said.join(", ")}. Baoboo picks this up within a few seconds.`);
  if (values.model !== undefined || clearModel)
    out(
      "A model change starts with the next question. An answer already in progress finishes on the old model.",
    );
  if (values.model !== undefined && list && !list.includes(values.model))
    out(
      `Heads up: ${hostTitle(effHost, cfg)}'s own list does not show "${values.model}" (it shows: ${list.slice(0, 6).join(", ")}${list.length > 6 ? ", ..." : ""}). The change is saved. If the next answer fails, run this again with a listed name.`,
    );
  if (values.model !== undefined && !list)
    out(
      "Baoboo can't check this name for this program. If the next answer fails, run this again with another name.",
    );
  if (folder !== undefined) {
    const note = macFolderNote(folder, {
      userHome: (d.userHome ?? realUserHome)(),
      platform: d.platform,
    });
    if (note) out(note);
  }
  if (host) {
    const row = next.agents.find((a) => a.device_id === agent.device_id)!;
    if (!(await d.report(home, row)))
      out("The Baoboo app will show the new program once this computer reaches the server.");
  }
  return 0;
}

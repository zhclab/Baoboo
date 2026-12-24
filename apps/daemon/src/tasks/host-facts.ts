// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostVersionOf } from "../core/host-version.js";
import { dirNow, type DirSource } from "../core/host-config.js";
import fs from "node:fs";
import { programId } from "./preflight/cache.js";
import path from "node:path";
import { execFile } from "../core/host-spawn.js";
import { processInfo } from "../core/proc.js";
import { HostRulesStore, type HostRules } from "../session-bind/host-rules.js";
import { HostWatchStore, revocationsWith } from "../session-bind/host-watch.js";
import { OUT_OF_CHAIN_KINDS } from "../session-bind/conformance.js";
import { forgetRecordedKinds } from "../session-bind/turns.js";
import {
  bakedBuiltAt,
  isReleaseBuild,
  shippedStillKnown,
  testForgetHost,
} from "../core/buildflags.js";
import { PresenceProbe, fsRegistryReader, type Presence } from "../session-bind/presence.js";
import {
  projectDirsOf,
  readRecordsFrom,
  transcriptPath,
  type TranscriptRecord,
} from "../session-bind/transcript.js";
import { atCheckpoint, checkpointReading, type CheckpointReading } from "../session-bind/turns.js";
import { claudeForkPoint, readSource, type ForkPoint, type SourceSnapshot } from "./fork-point.js";

export type CheckpointWhy =
  CheckpointReading | { kind: "wait"; why: "no_reply" } | { kind: "unreadable" };

export interface HostFacts {
  hostVersion(o?: { fresh?: boolean }): Promise<string | undefined>;
  presence(sessionId: string, cwd: string | undefined, rules?: HostRules): Promise<Presence>;
  checkpoint(
    sessionId: string,
    cwd: string | undefined,
    presence: Presence,
    rules?: HostRules,
  ): boolean;
  checkpointWhy?(
    sessionId: string,
    cwd: string | undefined,
    presence: Presence,
    rules?: HostRules,
  ): CheckpointWhy;
  revocations?(): { known: boolean; versions: readonly string[] };
  forkSource?(
    sessionId: string,
    cwd: string | undefined,
    rules?: HostRules,
  ): { snap: SourceSnapshot; point: ForkPoint } | undefined;
  transcriptBytes(sessionId: string, cwd: string | undefined): number;
  transcriptState?(
    sessionId: string,
    cwd: string | undefined,
  ): "present" | "missing" | "cannot_tell";
  rules(): HostRules;
  records(sessionId: string, cwd: string | undefined): TranscriptRecord[] | null;
  addOwnPid(pid: number): void;
  removeOwnPid(pid: number): void;
  purgeFork(forkId: string, cwd: string | undefined, dir?: string): boolean;
  stashFork?(forkId: string, cwd: string | undefined, dir?: string): boolean;
  rootDir?(): string;
  prepareFork?(sourceId: string, forkId: string, cwd: string | undefined, cutAt?: string): boolean;
  purgeCopy?(copyId: string, dir?: string): boolean;
  forksOf?(sourceId: string, sinceMs: number, token: string): { ours: string[]; others: number };
}

export function revocationsOf(
  store: Pick<HostRulesStore, "status" | "removedOf" | "lifts" | "watchTrust">,
  now: Date,
  watch?: Pick<HostWatchStore, "state">,
  build: { builtAt: number | undefined; release: boolean } = {
    builtAt: bakedBuiltAt(),
    release: isReleaseBuild(),
  },
): { known: boolean; versions: readonly string[] } {
  const r = revocationsWith(store, watch, now);
  const shippedPastGrace =
    store.status(now).kind === "shipped" && !shippedStillKnown(now.getTime(), build);
  return { known: r.known && !shippedPastGrace, versions: r.versions };
}

export { shippedStillKnown };

export function forgetVersion(rules: HostRules, version: string | undefined): HostRules {
  if (!version) return rules;
  const cc = rules.hosts["claude-code"];
  const drop = (l: readonly string[]): string[] => l.filter((v) => v !== version);
  const ccLevels = rules.levels?.["claude-code"];
  return {
    ...rules,
    hosts: {
      ...rules.hosts,
      "claude-code": {
        registry: drop(cc.registry),
        transcript: drop(cc.transcript),
        stream: drop(cc.stream),
      },
    },
    ...(rules.levels
      ? {
          levels: {
            ...rules.levels,
            ...(ccLevels
              ? {
                  "claude-code": Object.fromEntries(
                    Object.entries(ccLevels).map(([l, vs]) => [l, drop(vs ?? [])]),
                  ),
                }
              : {}),
          },
        }
      : {}),
  };
}

export class ClaudeHostFacts implements HostFacts {
  private readonly probe: PresenceProbe;
  private readonly own = new Set<number>();
  private version: { v: string | undefined; at: number; program: string | undefined } | undefined;
  private readonly rulesStore: HostRulesStore;
  private readonly watchStore: HostWatchStore;
  private readonly now: () => number;

  constructor(
    private readonly o: {
      claudeDir: DirSource;
      claudeBin: string;
      dataDir: string;
      env: NodeJS.ProcessEnv;
      now?: () => number;
      versionOf?: () => Promise<string | undefined>;
      watchStore?: HostWatchStore;
      proc?: (pid: number) => ReturnType<typeof processInfo>;
    },
  ) {
    this.now = o.now ?? Date.now;
    this.probe = new PresenceProbe({
      reader: fsRegistryReader(o.claudeDir),
      proc: o.proc ?? ((pid) => processInfo(pid)),
      now: this.now,
    });
    this.rulesStore = new HostRulesStore(o.dataDir);
    this.watchStore = o.watchStore ?? new HostWatchStore(o.dataDir);
    this.forget = testForgetHost(o.env);
    if (this.forget) forgetRecordedKinds(OUT_OF_CHAIN_KINDS);
  }
  private readonly forget: string | undefined;

  rules(): HostRules {
    return forgetVersion(this.rulesStore.current(new Date(this.now())), this.forget);
  }

  async hostVersion(o: { fresh?: boolean } = {}): Promise<string | undefined> {
    const t = this.now();
    const program = programId(this.o.claudeBin, this.o.env.PATH);
    if (
      !o.fresh &&
      this.version &&
      t - this.version.at < 60_000 &&
      this.version.program === program
    )
      return this.version.v;
    const v = this.o.versionOf
      ? await this.o.versionOf()
      : await new Promise<string | undefined>((resolve) => {
          execFile(
            this.o.claudeBin,
            ["--version"],
            { env: this.o.env, timeout: 10_000 },
            (err, stdout) => resolve(err ? undefined : hostVersionOf(String(stdout))),
          );
        });
    const after = programId(this.o.claudeBin, this.o.env.PATH);
    this.version = after === program ? { v, at: t, program } : undefined;
    return after === program ? v : undefined;
  }

  programChanged(): boolean {
    return (
      this.version !== undefined &&
      programId(this.o.claudeBin, this.o.env.PATH) !== this.version.program
    );
  }

  private file(sessionId: string, cwd: string | undefined): string | undefined {
    return transcriptPath(dirNow(this.o.claudeDir), cwd, sessionId);
  }

  revocations(): { known: boolean; versions: readonly string[] } {
    return revocationsOf(this.rulesStore, new Date(this.now()), this.watchStore);
  }

  async presence(sessionId: string, cwd: string | undefined, rules?: HostRules): Promise<Presence> {
    const f = this.file(sessionId, cwd);
    let age: number | null = null;
    try {
      if (f) age = Math.max(0, this.now() - fs.statSync(f).mtimeMs);
    } catch {
      age = null;
    }
    return this.probe.probe(sessionId, {
      transcriptAgeMs: age,
      ownPids: this.own,
      rules: rules ?? this.rules(),
    });
  }

  checkpoint(
    sessionId: string,
    cwd: string | undefined,
    presence: Presence,
    rules?: HostRules,
  ): boolean {
    const f = this.file(sessionId, cwd);
    if (!f) return false;
    try {
      const since = this.now() - fs.statSync(f).mtimeMs;
      return atCheckpoint(readRecordsFrom(f), presence, since, rules ?? this.rules());
    } catch {
      return false;
    }
  }

  checkpointWhy(
    sessionId: string,
    cwd: string | undefined,
    presence: Presence,
    rules?: HostRules,
  ): CheckpointWhy {
    const f = this.file(sessionId, cwd);
    if (!f) return { kind: "unreadable" };
    try {
      const since = this.now() - fs.statSync(f).mtimeMs;
      const records = readRecordsFrom(f);
      const r = checkpointReading(records, presence, since, rules ?? this.rules());
      if (
        r.kind === "wait" &&
        r.why === "turn_open" &&
        !records.some((x) => x.type === "assistant")
      )
        return { kind: "wait", why: "no_reply" };
      return r;
    } catch {
      return { kind: "unreadable" };
    }
  }

  forkSource(
    sessionId: string,
    cwd: string | undefined,
    rules?: HostRules,
  ): { snap: SourceSnapshot; point: ForkPoint } | undefined {
    const f = this.file(sessionId, cwd);
    const snap = f ? readSource(f) : undefined;
    return snap ? { snap, point: claudeForkPoint(snap, rules ?? this.rules()) } : undefined;
  }

  records(sessionId: string, cwd: string | undefined): TranscriptRecord[] | null {
    const f = this.file(sessionId, cwd);
    if (!f) return null;
    try {
      return readRecordsFrom(f);
    } catch {
      return null;
    }
  }

  transcriptState(
    sessionId: string,
    cwd: string | undefined,
  ): "present" | "missing" | "cannot_tell" {
    return transcriptStateIn(dirNow(this.o.claudeDir), cwd, sessionId);
  }

  transcriptBytes(sessionId: string, cwd: string | undefined): number {
    const f = this.file(sessionId, cwd);
    try {
      return f ? fs.statSync(f).size : 0;
    } catch {
      return 0;
    }
  }

  rootDir(): string {
    return dirNow(this.o.claudeDir);
  }

  purgeFork(forkId: string, cwd: string | undefined, dir?: string): boolean {
    return purgeForkIn(dir ?? dirNow(this.o.claudeDir), forkId, cwd);
  }

  stashFork(forkId: string, cwd: string | undefined, dir?: string): boolean {
    return stashForkIn(dir ?? dirNow(this.o.claudeDir), forkId, cwd);
  }

  prepareFork(sourceId: string, forkId: string, cwd: string | undefined, cutAt?: string): boolean {
    return prepareForkIn(dirNow(this.o.claudeDir), sourceId, forkId, cwd, cutAt);
  }

  addOwnPid(pid: number): void {
    this.own.add(pid);
  }
  removeOwnPid(pid: number): void {
    this.own.delete(pid);
  }
}

export const ASK_FORKS_FOLDER = "baoboo-ask-forks";

export function purgeForkIn(claudeDir: string, forkId: string, cwd: string | undefined): boolean {
  if (!/^[0-9a-f-]{36}$/.test(forkId)) return false;
  const projects = path.join(claudeDir, "projects");
  const dirs: string[] = [];
  dirs.push(...projectDirsOf(projects, cwd));
  try {
    for (const d of fs.readdirSync(projects)) dirs.push(path.join(projects, d));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  let ok = true;
  for (const d of new Set(dirs)) {
    for (const p of [path.join(d, `${forkId}.jsonl`), path.join(d, forkId)]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        ok = false;
      }
    }
  }
  return ok;
}

export function stashForkIn(
  claudeDir: string,
  forkId: string,
  cwd: string | undefined,
  folder: string = ASK_FORKS_FOLDER,
): boolean {
  if (!/^[0-9a-f-]{36}$/.test(forkId) || !cwd) return false;
  const projects = path.join(claudeDir, "projects");
  const froms = projectDirsOf(projects, cwd);
  const to = path.join(projects, folder);
  let ok = true;
  for (const [from, name] of froms.flatMap(
    (f) =>
      [
        [f, `${forkId}.jsonl`],
        [f, forkId],
      ] as const,
  )) {
    const src = path.join(from, name);
    try {
      fs.lstatSync(src);
    } catch {
      continue;
    }
    try {
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      const dst = path.join(to, name);
      fs.rmSync(dst, { recursive: true, force: true });
      fs.renameSync(src, dst);
    } catch {
      ok = false;
    }
  }
  return ok;
}

export const FRIEND_RUNS_FOLDER = "baoboo-friend-runs";

export const stashFriendRun = (claudeDir: string, sessionId: string, cwd: string): boolean =>
  stashForkIn(claudeDir, sessionId, cwd, FRIEND_RUNS_FOLDER);

export function transcriptStateIn(
  claudeDir: string,
  cwd: string | undefined,
  sessionId: string,
): "present" | "missing" | "cannot_tell" {
  const projects = path.join(claudeDir, "projects");
  const look = (p: string): "present" | "absent" | "cannot_tell" => {
    try {
      fs.statSync(p);
      return "present";
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "cannot_tell";
    }
  };
  let unsure = false;
  for (const d of projectDirsOf(projects, cwd)) {
    const r = look(path.join(d, `${sessionId}.jsonl`));
    if (r === "present") return r;
    if (r === "cannot_tell") unsure = true;
  }
  let dirs: string[];
  try {
    dirs = fs.readdirSync(projects);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" && !unsure ? "missing" : "cannot_tell";
  }
  for (const d of dirs) {
    const r = look(path.join(projects, d, `${sessionId}.jsonl`));
    if (r === "present") return r;
    if (r === "cannot_tell") unsure = true;
  }
  return unsure ? "cannot_tell" : "missing";
}

const RUN_BOOKKEEPING = new Set([
  "api-request",
  "api-request-shape",
  "api-request-blob",
  "cost-state",
  "last-prompt",
  "queue-operation",
]);

export function prepareForkIn(
  claudeDir: string,
  sourceId: string,
  forkId: string,
  cwd: string | undefined,
  cutAt?: string,
): boolean {
  const ID = /^[0-9a-f-]{36}$/;
  if (!ID.test(forkId) || !ID.test(sourceId) || forkId === sourceId || !cwd) return false;
  const file = transcriptPath(claudeDir, cwd, sourceId);
  let raw: string | undefined;
  if (file && path.basename(path.dirname(file)) !== ASK_FORKS_FOLDER) {
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        if (fs.fstatSync(fd).isFile()) raw = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
    }
  }
  if (raw === undefined) return false;
  const out: string[] = [];
  let cut = cutAt === undefined;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let e: { type?: unknown; uuid?: unknown };
    try {
      e = JSON.parse(line) as { type?: unknown; uuid?: unknown };
    } catch {
      continue;
    }
    if (typeof e.type === "string" && RUN_BOOKKEEPING.has(e.type)) continue;
    out.push(line.split(sourceId).join(forkId));
    if (cutAt !== undefined && e.uuid === cutAt) {
      cut = true;
      break;
    }
  }
  if (!cut || out.length === 0) return false;
  const to = path.join(claudeDir, "projects", ASK_FORKS_FOLDER);
  const dst = path.join(to, `${forkId}.jsonl`);
  const tmp = path.join(to, `.${forkId}.${process.pid}.tmp`);
  try {
    fs.mkdirSync(to, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, `${out.join("\n")}\n`, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, dst);
    return true;
  } catch {
    fs.rmSync(tmp, { force: true });
    return false;
  }
}

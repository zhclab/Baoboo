// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostVersionOf } from "../core/host-version.js";
import { dirNow, type DirSource } from "../core/host-config.js";
import fs from "node:fs";
import { programId } from "./preflight/cache.js";
import { execFile, execFileSync } from "../core/host-spawn.js";
import { listProcesses, type ProcRow } from "../core/proc.js";
import { HostRulesStore, type HostRules } from "../session-bind/host-rules.js";
import { codexIdle, type RolloutRecord } from "../session-bind/codex-rollout.js";
import { codexPresence, needsExeForCodex, type Presence } from "../session-bind/presence.js";
import type { TranscriptRecord } from "../session-bind/transcript.js";
import {
  CODEX_TASK_PATH,
  checkCodexFeatures,
  findRollout,
  readRolloutLines,
} from "./codex-task.js";
import path from "node:path";
import type { HostFacts } from "./host-facts.js";
import {
  codexForkPoint,
  isCodexCopy,
  readSource,
  type ForkPoint,
  type SourceSnapshot,
} from "./fork-point.js";

export class CodexHostFacts implements HostFacts {
  private version: { v: string | undefined; at: number; program: string | undefined } | undefined;
  private readonly rulesStore: HostRulesStore;
  private readonly now: () => number;
  private readonly own = new Set<number>();

  constructor(
    private readonly o: {
      codexHome: DirSource;
      codexBin: string;
      dataDir: string;
      env: NodeJS.ProcessEnv;
      now?: () => number;
      versionOf?: () => Promise<string | undefined>;
      processList?: () => Array<Pick<ProcRow, "args" | "exe">> | undefined;
      deleteThread?: (id: string) => boolean;
      featureList?: () => Promise<string | undefined>;
    },
  ) {
    this.now = o.now ?? Date.now;
    this.rulesStore = new HostRulesStore(o.dataDir);
  }

  rules(): HostRules {
    return this.rulesStore.current(new Date(this.now()));
  }

  async hostVersion(): Promise<string | undefined> {
    const t = this.now();
    const program = programId(this.o.codexBin, this.o.env.PATH);
    if (this.version && t - this.version.at < 60_000 && this.version.program === program)
      return this.version.v;
    const v = this.o.versionOf
      ? await this.o.versionOf()
      : await new Promise<string | undefined>((resolve) => {
          execFile(
            this.o.codexBin,
            ["--version"],
            { env: this.o.env, timeout: 10_000 },
            (err, stdout) => resolve(err ? undefined : hostVersionOf(String(stdout))),
          );
        });
    const after = programId(this.o.codexBin, this.o.env.PATH);
    this.version = after === program ? { v, at: t, program } : undefined;
    return after === program ? v : undefined;
  }

  async presence(sessionId: string): Promise<Presence> {
    return codexPresence(
      this.o.processList ? this.o.processList() : listProcesses(needsExeForCodex),
      sessionId,
    );
  }

  checkpoint(sessionId: string, _cwd: string | undefined, presence: Presence): boolean {
    if (presence.state !== "closed") return false;
    const f = findRollout(dirNow(this.o.codexHome), sessionId);
    if (!f) return false;
    try {
      return codexIdle(readRolloutLines(f) as unknown as RolloutRecord[]);
    } catch {
      return false;
    }
  }

  forkSource(sessionId: string): { snap: SourceSnapshot; point: ForkPoint } | undefined {
    const f = findRollout(dirNow(this.o.codexHome), sessionId);
    const snap = f ? readSource(f) : undefined;
    return snap ? { snap, point: codexForkPoint(snap) } : undefined;
  }

  transcriptBytes(sessionId: string): number {
    const f = findRollout(dirNow(this.o.codexHome), sessionId);
    try {
      return f ? fs.statSync(f).size : 0;
    } catch {
      return 0;
    }
  }

  records(): TranscriptRecord[] | null {
    return null;
  }

  forksOf(sourceId: string, sinceMs: number, token: string): { ours: string[]; others: number } {
    const out = { ours: [] as string[], others: 0 };
    const walk = (dir: string, depth: number): void => {
      let names: fs.Dirent[];
      try {
        names = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const n of names) {
        const p = path.join(dir, n.name);
        if (n.isDirectory() && depth < 3) walk(p, depth + 1);
        else if (n.isFile() && n.name.startsWith("rollout-") && n.name.endsWith(".jsonl")) {
          try {
            if (fs.statSync(p).mtimeMs < sinceMs) continue;
            const meta = readRolloutLines(p).find((r) => r.type === "session_meta")?.payload as
              { id?: unknown; forked_from_id?: unknown } | undefined;
            if (meta?.forked_from_id !== sourceId || typeof meta.id !== "string") continue;
            if (fs.readFileSync(p, "utf8").includes(token)) out.ours.push(meta.id);
            else out.others++;
          } catch {
          }
        }
      }
    };
    walk(path.join(dirNow(this.o.codexHome), "sessions"), 0);
    return out;
  }

  rootDir(): string {
    return dirNow(this.o.codexHome);
  }

  purgeFork(forkId: string, _cwd?: string, dir?: string): boolean {
    const home = dir ?? dirNow(this.o.codexHome);
    const f = findRollout(home, forkId);
    if (!f) return true;
    let isFork: boolean;
    let parent: string | undefined;
    try {
      const meta = readRolloutLines(f).find((r) => r.type === "session_meta")?.payload;
      isFork = typeof meta?.forked_from_id === "string";
      parent = isFork ? (meta?.forked_from_id as string) : undefined;
    } catch {
      isFork = false;
    }
    if (!isFork) return false;
    if (!this.deleteThread(forkId, home)) return false;
    return parent ? this.purgeCopy(parent, home) : true;
  }

  purgeCopy(copyId: string, dir?: string): boolean {
    const home = dir ?? dirNow(this.o.codexHome);
    const f = findRollout(home, copyId);
    if (!f || !isCodexCopy(f)) return true;
    return this.deleteThread(copyId, home);
  }

  private deleteThread(threadId: string, home: string): boolean {
    const del =
      this.o.deleteThread ??
      ((id: string): boolean => {
        try {
          execFileSync(this.o.codexBin, ["delete", "--force", id], {
            env: { ...this.o.env, CODEX_HOME: home },
            timeout: 20_000,
            stdio: "ignore",
          });
          return true;
        } catch {
          return false;
        }
      });
    for (let i = 0; i < 2; i++) {
      del(threadId);
      if (!findRollout(home, threadId)) return true;
    }
    return false;
  }

  private features: { version: string | undefined; ok: boolean } | undefined;

  async featuresOk(): Promise<boolean> {
    const v = await this.hostVersion();
    if (this.features && this.features.version === v) return this.features.ok;
    const list = this.o.featureList
      ? await this.o.featureList()
      : await new Promise<string | undefined>((resolve) => {
          let dir: string;
          try {
            dir = fs.mkdtempSync(path.join(this.o.dataDir, "codex-features-"));
          } catch {
            resolve(undefined);
            return;
          }
          execFile(
            this.o.codexBin,
            ["features", "list"],
            {
              env: { PATH: CODEX_TASK_PATH, HOME: dir, CODEX_HOME: dir },
              timeout: 20_000,
            },
            (err, stdout) => {
              fs.rmSync(dir, { recursive: true, force: true });
              resolve(err ? undefined : String(stdout));
            },
          );
        });
    const ok = list !== undefined && checkCodexFeatures(list).ok;
    this.features = { version: v, ok };
    return ok;
  }

  addOwnPid(pid: number): void {
    this.own.add(pid);
  }
  removeOwnPid(pid: number): void {
    this.own.delete(pid);
  }
}

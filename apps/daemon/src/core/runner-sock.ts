// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { tempDir } from "./host-paths.js";
import { readLock } from "./lock.js";
import { peerPid as kernelPeerPid } from "../team/peer.js";
import { registerOwnSecret } from "./own-secrets.js";

export const RUNNER_PROTOCOL = 1;
const MAX_LINE = 256 * 1024;
const sockMax = (platform: NodeJS.Platform): number => (platform === "darwin" ? 103 : 107);

const hash = (s: string, n = 16): string =>
  crypto.createHash("sha256").update(s).digest("hex").slice(0, n);

export const runnerTokenFile = (home: string): string => path.join(home, "runner.token");
export const runnerSockPathFile = (home: string): string => path.join(home, "runner.sockpath");

export function runnerSocketPath(home: string, o: { platform?: NodeJS.Platform } = {}): string {
  const platform = o.platform ?? process.platform;
  const abs = path.resolve(home);
  if (platform === "win32") return `\\\\.\\pipe\\baoboo-runner-${hash(abs)}`;
  const direct = path.join(abs, "runner.sock");
  if (Buffer.byteLength(direct) <= sockMax(platform)) return direct;
  try {
    const p = fs.readFileSync(runnerSockPathFile(abs), "utf8").trim();
    if (path.isAbsolute(p) && Buffer.byteLength(p) <= sockMax(platform)) return p;
  } catch {
  }
  return direct;
}

export const runnerNoSocketFile = (home: string): string => path.join(home, "runner.nosocket");

export function writeNoSocket(home: string, why: string): void {
  const f = runnerNoSocketFile(home);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({ pid: process.pid, why: why.replace(/\s+/g, " ").slice(0, 300) }),
    {
      mode: 0o600,
    },
  );
  fs.renameSync(tmp, f);
}

export function clearNoSocket(home: string): void {
  try {
    const r = JSON.parse(fs.readFileSync(runnerNoSocketFile(home), "utf8")) as { pid?: unknown };
    if (r.pid === process.pid) fs.rmSync(runnerNoSocketFile(home), { force: true });
  } catch {
  }
}

export function readNoSocket(home: string): { pid: number; why: string } | undefined {
  let r: { pid?: unknown; why?: unknown };
  try {
    r = JSON.parse(fs.readFileSync(runnerNoSocketFile(home), "utf8")) as typeof r;
  } catch {
    return undefined;
  }
  if (typeof r.pid !== "number" || typeof r.why !== "string") return undefined;
  const holder = readLock(path.join(home, "runner.lock"));
  return holder && holder.pid === r.pid ? { pid: r.pid, why: r.why } : undefined;
}

export const noSocketSentence = (pid: number, why: string): string =>
  `Baoboo is running (process ${pid}), but this command can't reach it (${why}). If it has no Terminal window, find process ${pid} in Activity Monitor on a Mac, or on Linux run:\n  ps -p ${pid} -o args=\nCheck that the command points to Baoboo before stopping it. If it runs in a Terminal window, press Ctrl-C there. If it starts at login, this stops that:\n  baoboo service uninstall\nTo turn it back on later, run:\n  baoboo service install`;

const FALLBACK_SOCK = "s";

export function serverSocketPath(
  home: string,
  platform: NodeJS.Platform = process.platform,
  bases: string[] = [tempDir(), "/tmp"],
): string {
  const abs = path.resolve(home);
  if (platform === "win32") return runnerSocketPath(abs, { platform });
  const direct = path.join(abs, "runner.sock");
  if (Buffer.byteLength(direct) <= sockMax(platform)) return direct;
  for (const base of bases) {
    if (Buffer.byteLength(path.join(base, "bb-XXXXXX", FALLBACK_SOCK)) > sockMax(platform))
      continue;
    const dir = fs.mkdtempSync(path.join(base, "bb-"));
    return path.join(dir, FALLBACK_SOCK);
  }
  throw new Error(
    "no folder has a path short enough for the line other Baoboo commands use to reach it",
  );
}

export function ensureSocketFolder(sock: string, home: string): void {
  const dir = path.dirname(sock);
  if (path.resolve(dir) === path.resolve(home)) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o077) !== 0)
    throw new Error(
      `the folder ${dir} is not private to you, so Baoboo won't open the line other Baoboo commands use to reach it there`,
    );
}

const hmac = (token: string, s: string): string =>
  crypto.createHmac("sha256", token).update(s).digest("hex");
const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function lines(sock: net.Socket, onLine: (l: string) => void): void {
  let buf = "";
  sock.setEncoding("utf8");
  sock.on("data", (d: string) => {
    buf += d;
    if (buf.length > MAX_LINE) {
      sock.destroy();
      return;
    }
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (l.trim()) onLine(l);
    }
  });
}
const send = (sock: net.Socket, m: object): void => {
  if (!sock.destroyed) sock.write(JSON.stringify(m) + "\n");
};
const parse = (l: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(l) as unknown;
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

export class RunnerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}


export interface RunnerConn {
  readonly id: number;
  subscribed: boolean;
  send(event: string, data: unknown): void;
  peerPid?(): Promise<number | undefined>;
  team?: { secret: string; pid: number; startMs: number; hostPid: number };
}

export interface RunnerHandlers {
  request(cmd: string, args: unknown, conn: RunnerConn): Promise<unknown> | unknown;
  closed?(conn: RunnerConn): void;
}

export class RunnerServer {
  private server: net.Server | undefined;
  private readonly conns = new Set<RunnerConn & { sock: net.Socket }>();
  private readonly socks = new Set<net.Socket>();
  private closing = false;
  private token = "";
  private nextId = 1;
  path: string;
  private readonly fixedPath: boolean;

  constructor(
    private readonly home: string,
    private readonly version: string,
    private readonly h: RunnerHandlers,
    sockPath?: string,
    private readonly sockBases?: string[],
  ) {
    this.fixedPath = sockPath !== undefined;
    this.path = sockPath ?? runnerSocketPath(home);
  }

  async start(): Promise<void> {
    this.token = crypto.randomBytes(32).toString("hex");
    registerOwnSecret(this.token);
    const tf = runnerTokenFile(this.home);
    const tmp = `${tf}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, this.token, { mode: 0o600 });
    fs.renameSync(tmp, tf);
    if (process.platform !== "win32") {
      if (!this.fixedPath)
        this.path = serverSocketPath(this.home, process.platform, this.sockBases);
      ensureSocketFolder(this.path, this.home);
      fs.rmSync(this.path, { force: true });
      if (path.dirname(this.path) !== path.resolve(this.home)) {
        const pf = runnerSockPathFile(this.home);
        fs.writeFileSync(`${pf}.tmp`, this.path, { mode: 0o600 });
        fs.renameSync(`${pf}.tmp`, pf);
      }
    }
    const server = net.createServer((sock) => this.accept(sock));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      const old = process.platform === "win32" ? undefined : process.umask(0o177);
      try {
        server.listen(this.path, () => {
          server.off("error", reject);
          resolve();
        });
      } finally {
        if (old !== undefined) process.umask(old);
      }
    });
    if (process.platform !== "win32") fs.chmodSync(this.path, 0o600);
  }

  broadcast(
    event: string,
    data: unknown,
    filter: (c: RunnerConn) => boolean = (c) => c.subscribed,
  ): void {
    for (const c of this.conns) if (filter(c)) c.send(event, data);
  }

  connections(): RunnerConn[] {
    return [...this.conns];
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const s of this.socks) s.destroy();
    this.socks.clear();
    for (const c of this.conns) c.sock.destroy();
    this.conns.clear();
    const s = this.server;
    this.server = undefined;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    if (process.platform !== "win32") {
      fs.rmSync(this.path, { force: true });
      if (path.dirname(this.path) !== path.resolve(this.home)) {
        fs.rmSync(path.dirname(this.path), { recursive: true, force: true });
        try {
          if (fs.readFileSync(runnerSockPathFile(this.home), "utf8") === this.path)
            fs.rmSync(runnerSockPathFile(this.home), { force: true });
        } catch {
        }
      }
    }
    try {
      if (fs.readFileSync(runnerTokenFile(this.home), "utf8") === this.token)
        fs.rmSync(runnerTokenFile(this.home), { force: true });
    } catch {
    }
  }

  private accept(sock: net.Socket): void {
    if (this.closing) return void sock.destroy();
    this.socks.add(sock);
    const nonce = crypto.randomBytes(16).toString("hex");
    let authed = false;
    const conn: RunnerConn & { sock: net.Socket } = {
      id: this.nextId++,
      subscribed: false,
      sock,
      send: (event, data) => send(sock, { event, data }),
      peerPid: () => kernelPeerPid(sock),
    };
    const helloTimer = setTimeout(() => sock.destroy(), 5000);
    helloTimer.unref();
    sock.on("error", () => undefined);
    sock.on("close", () => {
      clearTimeout(helloTimer);
      this.socks.delete(sock);
      if (this.conns.delete(conn)) this.h.closed?.(conn);
    });
    send(sock, { baoboo_runner: true, proto: RUNNER_PROTOCOL, version: this.version, nonce });
    lines(sock, (l) => {
      const m = parse(l);
      if (!m) return void sock.destroy();
      if (!authed) {
        clearTimeout(helloTimer);
        if (this.closing) return void sock.destroy();
        if (m.proto !== RUNNER_PROTOCOL) {
          send(sock, { ok: false, error: "protocol", proto: RUNNER_PROTOCOL });
          return void sock.end();
        }
        const cn = typeof m.nonce === "string" ? m.nonce : "";
        const auth = typeof m.auth === "string" ? m.auth : "";
        if (!/^[0-9a-f]{32}$/.test(cn) || !same(auth, hmac(this.token, `client|${nonce}|${cn}`))) {
          send(sock, { ok: false, error: "not_allowed" });
          return void sock.end();
        }
        authed = true;
        this.conns.add(conn);
        send(sock, { ok: true, proof: hmac(this.token, `server|${cn}|${nonce}`) });
        return;
      }
      const id = typeof m.id === "number" ? m.id : -1;
      const cmd = typeof m.cmd === "string" ? m.cmd : "";
      void (async () => {
        try {
          const data = await this.h.request(cmd, m.args, conn);
          send(sock, { id, ok: true, data: data ?? null });
        } catch (e) {
          send(sock, {
            id,
            ok: false,
            error: {
              code: e instanceof RunnerError ? e.code : "failed",
              message: e instanceof Error ? e.message : String(e),
            },
          });
        }
      })();
    });
  }
}


export interface RunnerClient {
  readonly version: string;
  request<T = unknown>(cmd: string, args?: unknown, timeoutMs?: number): Promise<T>;
  on(fn: (event: string, data: unknown) => void): void;
  onClose(fn: () => void): void;
  close(): void;
}

export type ConnectResult =
  | { ok: true; client: RunnerClient }
  | { ok: false; why: "none" | "not_allowed" | "unverified" | "protocol"; detail?: string };

export async function connectRunner(
  home: string,
  o: { timeoutMs?: number; sockPath?: string } = {},
): Promise<ConnectResult> {
  const sockPath = o.sockPath ?? runnerSocketPath(home);
  let token: string;
  try {
    token = fs.readFileSync(runnerTokenFile(home), "utf8").trim();
  } catch {
    return { ok: false, why: "none" };
  }
  registerOwnSecret(token);
  return new Promise<ConnectResult>((resolve) => {
    const sock = net.createConnection(sockPath);
    let settled = false;
    const done = (r: ConnectResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!r.ok) sock.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => done({ ok: false, why: "none" }), o.timeoutMs ?? 2000);
    sock.on("error", () => done({ ok: false, why: "none" }));
    const cn = crypto.randomBytes(16).toString("hex");
    let sn = "";
    let version = "";
    let stage: "hello" | "auth" | "open" = "hello";
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
    const listeners: Array<(event: string, data: unknown) => void> = [];
    const closers: Array<() => void> = [];
    let next = 1;
    sock.on("close", () => {
      done({ ok: false, why: "none" });
      for (const p of pending.values())
        p.rej(new RunnerError("closed", "the background program closed the connection"));
      pending.clear();
      for (const f of closers.splice(0)) f();
    });
    lines(sock, (l) => {
      const m = parse(l);
      if (!m) return void sock.destroy();
      if (stage === "hello") {
        if (m.baoboo_runner !== true) return done({ ok: false, why: "unverified" });
        if (m.proto !== RUNNER_PROTOCOL)
          return done({ ok: false, why: "protocol", detail: String(m.version ?? "") });
        sn = typeof m.nonce === "string" ? m.nonce : "";
        version = typeof m.version === "string" ? m.version : "";
        stage = "auth";
        send(sock, { proto: RUNNER_PROTOCOL, nonce: cn, auth: hmac(token, `client|${sn}|${cn}`) });
        return;
      }
      if (stage === "auth") {
        if (m.ok !== true)
          return done({
            ok: false,
            why: m.error === "protocol" ? "protocol" : "not_allowed",
          });
        if (typeof m.proof !== "string" || !same(m.proof, hmac(token, `server|${cn}|${sn}`)))
          return done({ ok: false, why: "unverified" });
        stage = "open";
        const client: RunnerClient = {
          version,
          request: <T>(cmd: string, args?: unknown, timeoutMs = 10_000) =>
            new Promise<T>((res, rej) => {
              const id = next++;
              const t = setTimeout(() => {
                pending.delete(id);
                rej(
                  new RunnerError(
                    "timeout",
                    "Baoboo's background program didn't answer in time. To check what happened, run:\n  baoboo status",
                  ),
                );
              }, timeoutMs);
              t.unref();
              pending.set(id, {
                res: (v) => {
                  clearTimeout(t);
                  res(v as T);
                },
                rej: (e) => {
                  clearTimeout(t);
                  rej(e);
                },
              });
              send(sock, { id, cmd, ...(args === undefined ? {} : { args }) });
            }),
          on: (fn) => void listeners.push(fn),
          onClose: (fn) => void closers.push(fn),
          close: () => sock.end(),
        };
        return done({ ok: true, client });
      }
      if (typeof m.event === "string") {
        for (const f of listeners) f(m.event, m.data);
        return;
      }
      const p = typeof m.id === "number" ? pending.get(m.id) : undefined;
      if (!p) return;
      pending.delete(m.id as number);
      if (m.ok === true) p.res(m.data);
      else {
        const e = (m.error ?? {}) as { code?: string; message?: string };
        p.rej(new RunnerError(e.code ?? "failed", e.message ?? "failed"));
      }
    });
  });
}

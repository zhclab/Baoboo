// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { findHolderWithVersion, type HolderFacts } from "./codex-holder.js";
import {
  CodexServerClient,
  type CodexServerEvent as ClientEvent,
  type CodexServerPort,
  type CodexThreadStatus as StatusWord,
} from "./codex-server.js";
import type {
  CodexHolderFacts,
  CodexServerEvent,
  CodexServerPortLike,
  CodexThreadStatus,
} from "./codex-codrive.js";
import type { CodexCodriveWiring } from "./codex-host.js";

export function toCodriveHolder(h: HolderFacts): CodexHolderFacts {
  const t = h.startedAt === null ? Number.NaN : Date.parse(h.startedAt);
  return {
    kind: h.kind,
    pid: h.pid,
    startedAt: Number.isFinite(t) ? t : null,
    exe: h.exe,
    exeInode: h.exeInode,
    inodeMatches: h.inodeMatches,
    version: h.version,
  };
}

export function toCodriveStatus(w: StatusWord): CodexThreadStatus {
  switch (w) {
    case "active":
      return { type: "active", activeFlags: [] };
    case "waitingOnApproval":
    case "waitingOnUserInput":
      return { type: "active", activeFlags: [w] };
    case "idle":
    case "notLoaded":
    case "systemError":
      return { type: w };
    default:
      return { type: "unknown" };
  }
}

export function toCodriveEvent(e: ClientEvent): CodexServerEvent | undefined {
  switch (e.kind) {
    case "notification":
      return {
        method: e.method,
        params:
          e.params && typeof e.params === "object" ? (e.params as Record<string, unknown>) : {},
      };
    case "closed":
    case "server_restarted":
    case "gave_up":
      return { method: "connection/closed" };
    default:
      return undefined;
  }
}

export function codrivePort(c: CodexServerPort): CodexServerPortLike {
  return {
    initialize: async () => ({ serverVersion: (await c.initialize()).serverVersion ?? "" }),
    status: async (threadId) => toCodriveStatus(await c.status(threadId)),
    resume: (threadId) => c.resume(threadId),
    startTurn: (threadId, text, clientId) => c.startTurn(threadId, text, clientId),
    interrupt: (threadId, turnId) => c.interrupt(threadId, turnId),
    onEvent: (cb) =>
      c.onEvent((e) => {
        const ev = toCodriveEvent(e);
        if (ev) cb(ev);
      }),
    close: () => c.close(),
  };
}

export interface CodexWiringOptions {
  codexHome: string;
  threadId: string;
  isMeasured?: (h: CodexHolderFacts) => boolean;
  client?: () => CodexServerPort & { socketPath?: string | undefined };
}

export function codexCodriveWiring(o: CodexWiringOptions): CodexCodriveWiring {
  const client = o.client ?? (() => new CodexServerClient({ codexHome: o.codexHome }));
  return {
    findHolder: async () =>
      toCodriveHolder(
        await findHolderWithVersion(o.codexHome, o.threadId, {
          serverInfo: async () => {
            const c = client();
            try {
              const r = await c.initialize();
              return { serverVersion: r.serverVersion, socketPath: c.socketPath ?? "" };
            } finally {
              await c.close();
            }
          },
        }),
      ),
    isMeasured: o.isMeasured ?? (() => false),
    server: async () => {
      const c = client();
      try {
        await c.initialize();
        await c.resume(o.threadId);
      } catch (e) {
        await c.close().catch(() => undefined);
        throw e;
      }
      return codrivePort(c);
    },
  };
}

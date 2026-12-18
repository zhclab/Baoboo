// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { relocatedHostStateFolders } from "../core/host-config.js";
import {
  HOST_LOGIN_FILES_IN_CLI_HOME,
  HOST_LOGIN_FILES_IN_HOME,
  SECRET_DIR_TEMPLATES,
  aiFolderName,
  expandTilde,
  hostContext,
} from "../core/host-paths.js";
import fs from "node:fs";
import path from "node:path";
import { localError } from "../api/errors.js";
import { newId } from "../core/util.js";
import { isInside, mimeFor, realpathOrNearest } from "../mcp/files.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import { BindStore, type DeliveryRow } from "./bind-store.js";
import { plainlyInside, type AreaPins, type PinnedRoot } from "../core/path-identity.js";
import { defaultClaudeDir, gatedTurn } from "./claude-host.js";
import { mapperRulesInForce } from "../status/mappers/host-versions.js";
import { extractTurn, readRecordsFrom, transcriptPath } from "./transcript.js";
import type { TurnSnapshot } from "./types.js";
import { scanForOthers as scanSecrets } from "../tasks/secret-unlabelled.js";
import { ASK_SECRET_PATH_RE, SECRET_FILE_RE } from "./secret-files.js";
import { scanFileForOthers } from "../mcp/file-scan.js";
import { heldContentSha } from "./held-content.js";

export const DEFAULT_DENY_PATHS: readonly string[] = SECRET_DIR_TEMPLATES;
export const SECRET_FILE_NAMES = SECRET_FILE_RE;

function loginFileIds(
  home: string,
  workspacesRoot: string | undefined,
  hostDirs: readonly string[] = [],
): Set<string> {
  const ids = new Set<string>();
  const add = (f: string): void => {
    try {
      const st = fs.statSync(f, { bigint: true });
      if (st.isFile()) ids.add(`${st.dev}:${st.ino}`);
    } catch {
    }
  };
  for (const r of HOST_LOGIN_FILES_IN_HOME) add(path.join(home, r));
  for (const d of hostDirs) for (const f of HOST_LOGIN_FILES_IN_CLI_HOME) add(path.join(d, f));
  const ls = (d: string): string[] => {
    try {
      return fs.readdirSync(d);
    } catch {
      return [];
    }
  };
  const cliHomeRoots: string[] = [];
  if (workspacesRoot) {
    for (const ai of ls(workspacesRoot))
      cliHomeRoots.push(path.join(workspacesRoot, ai, "cli-homes"));
    for (const dev of ls(path.join(path.dirname(workspacesRoot), "CliHomes")))
      cliHomeRoots.push(path.join(path.dirname(workspacesRoot), "CliHomes", dev));
  }
  for (const root of cliHomeRoots)
    for (const host of ls(root)) {
      for (const f of HOST_LOGIN_FILES_IN_CLI_HOME) add(path.join(root, host, f));
      for (const r of HOST_LOGIN_FILES_IN_HOME) add(path.join(root, host, r));
    }
  return ids;
}

export const isLoginFile = (
  real: string,
  home: string,
  workspacesRoot: string | undefined,
  hostDirs: readonly string[] = [],
): boolean => {
  try {
    const st = fs.statSync(real, { bigint: true });
    return loginFileIds(home, workspacesRoot, hostDirs).has(`${st.dev}:${st.ino}`);
  } catch {
    return false;
  }
};

const stores = new WeakMap<object, BindStore>();
function bindStoreOf(rt: AgentRuntime): BindStore {
  let b = stores.get(rt.store);
  if (!b) stores.set(rt.store, (b = new BindStore(rt.store)));
  return b;
}

export interface GuardResult {
  wakeId: string;
  delivery: DeliveryRow;
}

function expand(p: string): string {
  return expandTilde(p, hostContext().home);
}

export function currentSessionId(env: NodeJS.ProcessEnv): string | undefined {
  return env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || undefined;
}

export function scopedPeek(
  bs: BindStore,
  host: {
    peekTurn(nonce: string, fromOffset?: number): TurnSnapshot;
    transcriptFile?(): string | undefined;
  },
  row: DeliveryRow,
  env: NodeJS.ProcessEnv = process.env,
): TurnSnapshot {
  if (host.transcriptFile) {
    const mine = host.transcriptFile();
    const pinned = deliveryTranscript(bs, row, env);
    if (!mine || !pinned || !sameFile(mine, pinned))
      return { seen: false, complete: false, text: null };
  }
  return host.peekTurn(row.nonce, row.offset);
}

function sameFile(a: string, b: string): boolean {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

const UNSEEN_FENCE_MS = 30 * 60_000;

export function deliveryTranscript(
  bs: BindStore,
  row: DeliveryRow,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const b = bs.getBinding();
  const cwd = row.workdir || undefined;
  const real = bs.deliveryPins(row.wake_id)?.project?.anchor?.real;
  const pinned = real ? [real] : [];
  if (b && b.host !== "codex" && b.hostDir && b.nativeSessionId === row.session_id) {
    const own = transcriptPath(b.hostDir, cwd, row.session_id, pinned);
    if (own) return own;
  }
  return transcriptPath(defaultClaudeDir(env), cwd, row.session_id, pinned);
}

export function governingDelivery(
  rt: AgentRuntime,
  env: NodeJS.ProcessEnv,
  now = Date.now(),
):
  | {
      row: DeliveryRow;
      snap?: ReturnType<typeof extractTurn>;
      notItsTurn?: boolean;
      ownerTurn?: boolean;
    }
  | undefined {
  const bs = bindStoreOf(rt);
  const sid = currentSessionId(env);
  const open: Array<{ row: DeliveryRow; snap?: ReturnType<typeof extractTurn> }> = [];
  for (const row of sid ? bs.fencedAllFor(sid) : bs.fencedAll()) {
    const file = deliveryTranscript(bs, row, env);
    const snap = file
      ? gatedTurn(readRecordsFrom(file, row.offset), row.nonce, mapperRulesInForce())
      : undefined;
    if (snap?.seen && snap.complete && (!snap.background || snap.ownerResumed)) {
      bs.closeFence(row.wake_id);
    } else if (
      !snap?.seen &&
      now - Date.parse(row.created_at) > UNSEEN_FENCE_MS &&
      row.state === "done"
    ) {
      bs.closeFence(row.wake_id);
    } else open.push({ row, snap });
  }
  if (open.length > 0 && open.every((o) => o.snap && !o.snap.seen))
    return { ...open[0]!, notItsTurn: true, ownerTurn: true };
  if (open.length === 1) return open[0]!;
  if (open.length > 1) {
    const running = open.filter((o) => o.snap?.seen && !o.snap.complete);
    if (running.length === 1) return running[0]!;
    if (running.length === 0) {
      const background = open.filter((o) => o.snap?.seen);
      if (background.length === 1) return background[0]!;
    }
    return { ...open[0]!, notItsTurn: true };
  }
  const wake = rt.tracker.current()?.wake.id;
  const rr = wake ? bs.resumeRow(wake) : undefined;
  if (rr && !rr.fence_closed) return { row: rr };
  return undefined;
}

export function guardBoundSend(
  rt: AgentRuntime,
  x: {
    chatId: string;
    text?: string;
    filePath?: string;
    conversationId?: string;
    mentions?: readonly string[];
  },
  env: NodeJS.ProcessEnv = process.env,
): GuardResult | undefined {
  const bs = bindStoreOf(rt);
  const g = governingDelivery(rt, env);
  if (!g) return undefined;
  const { row, snap } = g;
  const turnWhy = turnRefusal(g);
  if (turnWhy) throw localError("forbidden", turnWhy);
  if (x.conversationId !== undefined && x.conversationId !== row.conversation_id) {
    throw localError(
      "forbidden",
      `Not sent: while you are answering a message that came through Baoboo you can only send to the chat it came from (chat_id=${row.conversation_id}). Writing to other chats is for the owner.`,
    );
  }
  if (snap?.mixed) {
    throw localError(
      "forbidden",
      "Not sent: this turn also holds input that didn't come with the requester's message (for example the owner typing here), so its answer can't go to the requester. Leave the answer unsent. Baoboo may not deliver that request again, so do not count on it.",
    );
  }
  const hold = (
    kind: "secret" | "file",
    detail: string,
    message: string,
    realPath?: string,
  ): never => {
    bs.addHeld({
      id: newId(),
      wake_id: row.wake_id,
      chat_id: x.chatId,
      conversation_id: row.conversation_id,
      kind,
      text: x.text ?? null,
      file_path: realPath ?? x.filePath ?? null,
      reply_to: null,
      mentions: [...(x.mentions ?? [])],
      detail,
      content_sha: heldContentSha(x.text ?? null, realPath ?? x.filePath ?? null),
    });
    throw localError("owner_review", message);
  };
  if (x.text) {
    const scan = scanSecrets(x.text);
    if (scan.hit)
      hold(
        "secret",
        `looks like: ${scan.kinds.join(", ")}`,
        "Not sent: the text looks like it contains a secret, so it was saved for the owner to review in Baoboo. Don't send it again; to answer now, send a reply without the secret.",
      );
  }
  if (x.filePath) {
    const v = outboundFileVerdict(rt, row, x.filePath);
    if (v?.kind === "forbidden") throw localError("forbidden", v.message);
    if (v?.kind === "hold") hold("file", v.detail, v.said ?? HOLD_FILE_NAME, v.real);
  }
  return { wakeId: row.wake_id, delivery: row };
}

export function recordBoundReply(
  rt: AgentRuntime,
  g: GuardResult,
  conversationId: string,
  messageId: string | null,
): void {
  if (g.delivery.conversation_id === conversationId)
    bindStoreOf(rt).markToolReplied(g.wakeId, messageId);
}

export function turnRefusal(g: { row: DeliveryRow; notItsTurn?: boolean }): string | undefined {
  if (g.notItsTurn)
    return "Not sent: a question from Baoboo is still open in this conversation, and this reply can't be matched to it. Let that question finish, then try again. If this was its answer, ask the person to send the question again.";
  if (g.row.outcome === "disconnected" || g.row.delivery === "disconnected")
    return "Not sent: this conversation was disconnected while you were answering, so the reply was dropped. The owner can open Baoboo and share the conversation again; then the person can ask again.";
  return undefined;
}

const HOLD_FILE_NAME =
  "Not sent: this file isn't one that may be sent to the requester, so it was saved for the owner to review in Baoboo. Choose an allowed project file, or answer in text.";
const HOLD_FILE_SECRET =
  "Not sent: this file may hold a key or password, so it was saved for the owner to review in Baoboo. Answer in text, without the secret.";
const HOLD_FILE_UNSCANNABLE =
  "Not sent: Baoboo can't check this kind of file for keys, so it was saved for the owner to review in Baoboo. Answer in text instead.";

type FileVerdict =
  | { kind: "forbidden"; message: string }
  | { kind: "hold"; detail: string; real: string; said?: string }
  | undefined;

export const CHAT_ONLY_NOT_SAVED =
  "Not saved: this chat is Chat only, so files sent here are not kept on this computer. Answer in text and tell the sender.";

function outboundFileVerdict(rt: AgentRuntime, row: DeliveryRow, filePath: string): FileVerdict {
  if (row.mode === "discuss_only")
    return {
      kind: "forbidden",
      message:
        "Not sent: this request is Chat only, so the file was not sent. Answer in text and tell the requester the file was left out.",
    };
  const real = realpathOrNearest(filePath);
  const pins = bindStoreOf(rt).deliveryPins(row.wake_id);
  const project = row.workdir ? pins?.project : undefined;
  const unpinned = !!row.workdir && project === undefined;
  const wd = project?.anchor?.real ?? "";
  const lexicalInside = !!wd && isInside(path.resolve(expand(filePath)), wd);
  const denied = [
    ...(pins?.denyReal ?? []),
    ...[...row.deny_paths, ...DEFAULT_DENY_PATHS].map((d) => realpathOrNearest(expand(d))),
  ];
  const inDeny = denied.some((d) => isInside(real, d));
  const outside = !wd || !project || !isInside(real, wd) || !plainlyInside(real, [project]);
  if (lexicalInside && (outside || inDeny)) {
    return {
      kind: "forbidden",
      message: `Not sent: ${filePath} points outside the project folder or into a protected place, so it can't be sent. Choose another project file, or answer in text.`,
    };
  }
  const hostDirs = [
    ...relocatedHostStateFolders(),
    ...(bindStoreOf(rt).getBinding()?.hostDir ? [bindStoreOf(rt).getBinding()!.hostDir!] : []),
  ];
  const login = isLoginFile(real, hostContext().home, rt.workspacesDir, hostDirs);
  const written = path.resolve(expand(filePath));
  const secret = ASK_SECRET_PATH_RE.test(real) || ASK_SECRET_PATH_RE.test(written);
  if (inDeny || outside || login || secret) {
    return {
      kind: "hold",
      detail: inDeny
        ? "in a protected location"
        : unpinned
          ? "the project folder of this request could not be confirmed"
          : outside
            ? "outside the project folder"
            : login
              ? "is a sign-in file of an AI tool"
              : SECRET_FILE_NAMES.test(real) || SECRET_FILE_NAMES.test(written)
                ? "looks like a key or credentials file"
                : "is inside a .git folder",
      real,
    };
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
  }
  if (fd !== undefined) {
    try {
      if (fs.fstatSync(fd).isFile()) {
        const scan = scanFileForOthers(fd, mimeFor(real));
        if (!scan.ok)
          return {
            kind: "hold",
            detail:
              scan.why === "secret"
                ? "may hold a key or password"
                : "is a kind of file Baoboo can't check for keys",
            real,
            said: scan.why === "secret" ? HOLD_FILE_SECRET : HOLD_FILE_UNSCANNABLE,
          };
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  return undefined;
}

export type ReadFence =
  { chat: string; refused?: undefined } | { chat?: undefined; refused: string };

export const READ_TURN_UNMATCHED =
  "Not shown: a question that came through Baoboo is still open in this conversation, and this step can't be matched to it, so other chats and people stay private for now. Try again once that question is answered.";

export function readFence(
  rt: AgentRuntime,
  env: NodeJS.ProcessEnv = process.env,
): ReadFence | undefined {
  if (rt.sendOnlyTo !== undefined) return { chat: rt.sendOnlyTo };
  const g = governingDelivery(rt, env);
  if (!g) return undefined;
  if (g.notItsTurn) return { refused: READ_TURN_UNMATCHED };
  if (g.row.role === "owner_instruction") return undefined;
  return { chat: g.row.conversation_id };
}

export function guardGovernedUpload(
  rt: AgentRuntime,
  filePath: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const g = governingDelivery(rt, env);
  if (!g) return;
  const why = turnRefusal(g);
  if (why) throw localError("forbidden", why.replace(/^Not sent:/, "Not posted:"));
  const v = outboundFileVerdict(rt, g.row, filePath);
  if (v?.kind === "forbidden") throw localError("forbidden", v.message);
  if (v?.kind === "hold")
    throw localError(
      "forbidden",
      `Not posted: ${filePath} isn't a file that may be shared while answering a message that came through Baoboo (${v.detail}). Leave it out, or post without it.`,
    );
}

export function governedFileScope(
  rt: AgentRuntime,
  use: "send" | "download",
  env: NodeJS.ProcessEnv = process.env,
): GovernedFileScope | undefined {
  const g = governingDelivery(rt, env);
  if (!g) return undefined;
  const refused = turnRefusal(g);
  if (refused) return { requireInside: [], fileRoots: [], refused };
  if (use === "download" && g.row.mode === "discuss_only")
    return { requireInside: [], fileRoots: [], refused: CHAT_ONLY_NOT_SAVED };
  const pins = bindStoreOf(rt).deliveryPins(g.row.wake_id);
  const requireInside: PinnedRoot[] = [];
  if (g.row.workdir && pins?.project) requireInside.push(pins.project);
  if (use === "download" && pins?.area) {
    const own = ownFolderPin(rt.workspacesDir, rt.handle, pins.area);
    if (own) requireInside.push(own);
  }
  return {
    requireInside,
    fileRoots: pins?.fileRoots ?? requireInside,
    ...(pins?.area ? { pins: pins.area } : {}),
  };
}

export interface GovernedFileScope {
  requireInside: PinnedRoot[];
  fileRoots: PinnedRoot[];
  pins?: AreaPins;
  refused?: string;
}

export function governedRuntime(
  rt: AgentRuntime,
  use: "send" | "download",
  env: NodeJS.ProcessEnv = process.env,
): AgentRuntime | undefined {
  const gs = governedFileScope(rt, use, env);
  if (!gs) return undefined;
  if (gs.refused)
    throw localError(
      "forbidden",
      use === "download" ? gs.refused.replace(/^Not sent:/, "Not saved:") : gs.refused,
    );
  const area = rt.areaPins
    ? { areaPins: rt.areaPins, ...(gs.pins ? { alsoAreaPins: gs.pins } : {}) }
    : gs.pins
      ? { areaPins: gs.pins }
      : {};
  const { alsoAreaPins: _drop, ...base } = rt;
  void _drop;
  return { ...base, fileRoots: gs.fileRoots, requireInside: gs.requireInside, ...area };
}

function ownFolderPin(workspacesDir: string, handle: string, a: AreaPins): PinnedRoot | undefined {
  const name = aiFolderName(handle);
  const root = a.root;
  if (name === undefined || root?.real === undefined || root.tail.length !== 0) return undefined;
  const p = path.join(path.resolve(workspacesDir), name);
  return a.own !== undefined
    ? { path: p, anchor: { id: a.own, tail: [], real: path.join(root.real, name) } }
    : { path: p, anchor: { id: root.id, tail: [name], real: root.real } };
}

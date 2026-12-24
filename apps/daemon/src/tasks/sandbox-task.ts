// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { withoutMentions } from "./ask-no-handoff.js";
import { fileTroubles, skippedLine } from "./sandbox-files-note.js";
import { dirNow, sessionClaudeEnv, type DirSource } from "../core/host-config.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  BUDGET_LIMITS,
  LIMITS,
  ChangesResolveEventPayloadSchema,
  TASK_LIMITS,
  type BudgetPreset,
} from "@baoboo/protocol";
import { execFileSync } from "../core/host-spawn.js";
import { otherAiAreas } from "../core/config.js";
import { mayHandOff, reportHandOff, reportRelease } from "../core/wake-report.js";
import { codexDevRootsNow, codexForkUsable } from "./codex-task.js";
import type { Logger } from "../core/logger.js";
import type { Store } from "../core/store.js";
import { ApiError } from "../api/errors.js";
import { errorMessage, newId } from "../core/util.js";
import type { RunHandle } from "../headless/proc.js";
import { messageTypeFor, mimeFor } from "../mcp/files.js";
import { ToolHandlers } from "../mcp/handlers.js";
import {
  PathRefused,
  openNoLinks,
  pinnedProject,
  type VerifiedFile,
} from "../core/path-identity.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import type { BindingRecord, BindStore } from "../session-bind/bind-store.js";
import { scanForOthers as scanSecrets } from "./secret-unlabelled.js";
import { RunLifecycle, failed } from "../status/lifecycle.js";
import type { HostFacts } from "./host-facts.js";
import type { TaskReplyHost } from "./reply-mcp.js";
import { TASK_REPLY_TOOL_FULL } from "./reply-mcp.js";
import { NO_ANSWER_LINE, REPLY_KEPT_NOTE, pickAnswer } from "./reply-pick.js";
import { parseStream } from "./ask-claude.js";
import {
  checkPatchFile,
  reviewDoc,
  type ChangedFile,
  type CheckResult,
} from "./sandbox-changes.js";
import { sandboxPrompt } from "./sandbox-claude.js";
import { ensureBase, newOwnerToken, provenOurs, removePlace } from "./sandbox-copy.js";
import { registerOwnSecret } from "../core/own-secrets.js";
import { runSandbox, type SandboxRunInput, type SandboxRunResult } from "./sandbox-run.js";
import type { TaskRow, TaskStore } from "./task-store.js";
import type { TaskIo, TaskWake } from "./engine.js";
import { untilChecked, type LockWaiter } from "../session-bind/grants-files.js";
import { heldContentSha } from "../session-bind/held-content.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sandbox_copy (
  copy_key TEXT PRIMARY KEY, fork_key TEXT NOT NULL, owner_token TEXT NOT NULL, native_child_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL, grants_json TEXT NOT NULL, base_tree TEXT NOT NULL, base_commit TEXT NOT NULL,
  dirty INTEGER NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_changes (
  task_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, grantee TEXT NOT NULL, fork_key TEXT NOT NULL, copy_key TEXT NOT NULL,
  patch_file TEXT NOT NULL, patch_sha256 TEXT NOT NULL, files_json TEXT NOT NULL, doc TEXT NOT NULL, state TEXT NOT NULL,
  created_at INTEGER NOT NULL, resolved_at INTEGER, card_message_id TEXT
);
`;

export function sandboxTimeoutMs(
  budget: BudgetPreset,
  limits: { runMs: number } | undefined,
): number {
  return Math.min(
    BUDGET_LIMITS[budget].sandbox_runtime_ms,
    limits?.runMs ?? Number.POSITIVE_INFINITY,
  );
}

export interface CopyRow {
  fork_key: string;
  copy_key: string;
  owner_token: string;
  native_child_id: string;
  conversation_id: string;
  grants_json: string;
  base_tree: string;
  base_commit: string;
  dirty: number;
  created_at: number;
  last_used_at: number;
  state: string;
}

export interface ChangesRow {
  task_id: string;
  conversation_id: string;
  grantee: string;
  fork_key: string;
  copy_key: string;
  patch_file: string;
  patch_sha256: string;
  files_json: string;
  doc: string;
  state: string;
  created_at: number;
  resolved_at: number | null;
  card_message_id: string | null;
}

function known(r: CopyRow | undefined): CopyRow | undefined {
  if (r) registerOwnSecret(r.owner_token);
  return r;
}

export class SandboxRecords {
  constructor(private readonly store: Store) {
    store.db.exec(SCHEMA);
  }
  private get db() {
    return this.store.db;
  }
  copyByKey(copyKey: string): CopyRow | undefined {
    return known(
      this.db.prepare("SELECT * FROM sandbox_copy WHERE copy_key = ?").get(copyKey) as
        CopyRow | undefined,
    );
  }
  copy(forkKey: string): CopyRow | undefined {
    return known(
      this.db
        .prepare(
          "SELECT * FROM sandbox_copy WHERE fork_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .get(forkKey) as CopyRow | undefined,
    );
  }
  copies(): CopyRow[] {
    return (
      this.db.prepare("SELECT * FROM sandbox_copy WHERE state = 'open'").all() as CopyRow[]
    ).map((r) => known(r)!);
  }
  beginCopy(r: Omit<CopyRow, "state" | "base_tree" | "base_commit" | "dirty">): void {
    this.db
      .prepare(
        `INSERT INTO sandbox_copy (fork_key, copy_key, owner_token, native_child_id, conversation_id, grants_json, base_tree, base_commit,
           dirty, created_at, last_used_at, state) VALUES (?, ?, ?, ?, ?, ?, '', '', 0, ?, ?, 'preparing')`,
      )
      .run(
        r.fork_key,
        r.copy_key,
        r.owner_token,
        r.native_child_id,
        r.conversation_id,
        r.grants_json,
        r.created_at,
        r.last_used_at,
      );
  }
  openCopy(
    copyKey: string,
    p: { baseTree: string; baseCommit: string; dirty: boolean; state: string; at: number },
  ): void {
    this.db
      .prepare(
        "UPDATE sandbox_copy SET base_tree = ?, base_commit = ?, dirty = ?, last_used_at = ?, state = ? WHERE copy_key = ?",
      )
      .run(p.baseTree, p.baseCommit, p.dirty ? 1 : 0, p.at, p.state, copyKey);
  }
  putCopy(r: CopyRow): void {
    this.db
      .prepare(
        `INSERT INTO sandbox_copy (fork_key, copy_key, owner_token, native_child_id, conversation_id, grants_json, base_tree, base_commit,
           dirty, created_at, last_used_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.fork_key,
        r.copy_key,
        r.owner_token,
        r.native_child_id,
        r.conversation_id,
        r.grants_json,
        r.base_tree,
        r.base_commit,
        r.dirty,
        r.created_at,
        r.last_used_at,
        r.state,
      );
  }
  setChild(copyKey: string, child: string): void {
    this.db
      .prepare("UPDATE sandbox_copy SET native_child_id = ? WHERE copy_key = ?")
      .run(child, copyKey);
  }
  touchCopy(copyKey: string, at: number): void {
    this.db.prepare("UPDATE sandbox_copy SET last_used_at = ? WHERE copy_key = ?").run(at, copyKey);
  }
  markStale(forkKey: string): void {
    this.db
      .prepare(
        "UPDATE sandbox_copy SET state = 'stale' WHERE fork_key = ? AND state IN ('open', 'preparing')",
      )
      .run(forkKey);
  }
  kept(): CopyRow[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM sandbox_copy WHERE state IN ('open', 'stale', 'preparing', 'broken')",
        )
        .all() as CopyRow[]
    ).map((r) => known(r)!);
  }
  setCopyState(copyKey: string, state: string): void {
    this.db.prepare("UPDATE sandbox_copy SET state = ? WHERE copy_key = ?").run(state, copyKey);
  }
  putChanges(r: ChangesRow): void {
    this.db
      .prepare(
        `INSERT INTO task_changes (task_id, conversation_id, grantee, fork_key, copy_key, patch_file, patch_sha256, files_json, doc,
           state, created_at, resolved_at, card_message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.task_id,
        r.conversation_id,
        r.grantee,
        r.fork_key,
        r.copy_key,
        r.patch_file,
        r.patch_sha256,
        r.files_json,
        r.doc,
        r.state,
        r.created_at,
        r.resolved_at,
        r.card_message_id,
      );
  }
  changes(taskId: string): ChangesRow | undefined {
    return this.db.prepare("SELECT * FROM task_changes WHERE task_id = ?").get(taskId) as
      ChangesRow | undefined;
  }
  pending(): ChangesRow[] {
    return this.db
      .prepare("SELECT * FROM task_changes WHERE state = 'pending' ORDER BY created_at")
      .all() as ChangesRow[];
  }
  resolve(taskId: string, state: "merged" | "discarded" | "expired", at: number): boolean {
    return (
      this.db
        .prepare(
          "UPDATE task_changes SET state = ?, resolved_at = ? WHERE task_id = ? AND state = 'pending'",
        )
        .run(state, at, taskId).changes === 1
    );
  }
  setCard(taskId: string, messageId: string | null): void {
    this.db
      .prepare("UPDATE task_changes SET card_message_id = ? WHERE task_id = ?")
      .run(messageId, taskId);
  }
}

export interface SandboxHost {
  rt: AgentRuntime;
  tasks: TaskStore;
  bs: BindStore;
  facts: HostFacts;
  log: Logger;
  now(): number;
  replyHost: TaskReplyHost;
  ensureReplyHost(): Promise<void>;
  allowedNow(w: TaskWake, b: BindingRecord, task: TaskRow, lw?: LockWaiter): boolean | "busy";
  stillHolds(grantsJson: string): boolean;
  post(
    w: TaskWake,
    b: BindingRecord,
    task: TaskRow,
    slot: Slot,
    body: Record<string, unknown>,
    clientMsgId?: string,
  ): Promise<string | null>;
  track(wakeId: string, slot: Slot): void;
  askerMark(w: TaskWake): Promise<string>;
  untrack(wakeId: string): void;
  ownerId(): string | undefined;
  reportIndex(): void;
  claudeBin: string;
  agentDir: string;
  env: NodeJS.ProcessEnv;
  model?: string | undefined;
  home: string;
  dataDir: string;
  cacheDir?: string | undefined;
  pollMs: number;
  seams?:
    | Pick<SandboxRunInput, "freeBytes" | "sweep" | "diskGrowth" | "diskPollMs" | "turnWaitMs">
    | undefined;
  codex?: {
    facts: HostFacts;
    bin: string;
    home: DirSource;
    featureCheck?: () => Promise<boolean>;
  };
}

export const CODEX_TASK_TOOLS = ["mcp__baoboo__reply"] as const;
export const CODEX_TASK_BEARER = "BAOBOO_TASK_TOKEN";

export interface Slot {
  handle?: RunHandle;
  cancelled?: string;
  takenBack?: boolean;
  post?: AbortController;
}

const STATUS_WORD: Record<ChangedFile["status"], string> = {
  added: "added",
  modified: "modified",
  deleted: "deleted",
  mode: "mode change",
  binary: "binary",
  symlink: "symbolic link",
};

export const changedLine = (n: number, a: number, d: number): string =>
  `Changed ${n} ${n === 1 ? "file" : "files"} (+${a} −${d}). Waiting for the AI's owner to review.`;

export const CHECK_LINE: Record<CheckResult, string> = {
  applies: "Applies cleanly to your project now.",
  does_not_apply: "Does not apply: your project changed since.",
  not_git_root: "Could not check: the project folder is no longer the top of a git repository.",
  no_patch: "Could not check: the patch file is gone.",
  patch_changed: "Could not check: the patch file was changed.",
};

export function inlineSafe(s: string, max = 300): string {
  let out = "";
  for (const ch of String(s).normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    const bad =
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069) ||
      c === 0xfeff;
    out += bad ? "·" : ch;
    if (out.length >= max) return out.slice(0, max) + "…";
  }
  return out;
}

export function ownerCard(o: {
  taskId: string;
  friend: { name: string; baoboo_id: string };
  folder: string;
  files: ChangedFile[];
  added: number;
  deleted: number;
  baseCommit: string;
  dirty: boolean;
  check: CheckResult;
}): string {
  const flaggedCount = o.files.filter((f) => f.flag).length;
  const ordered = [...o.files].sort((a, b) =>
    a.flag !== b.flag ? (a.flag ? -1 : 1) : a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const shown = ordered.slice(0, 50);
  const lines = [
    `${inlineSafe(o.friend.name, 80)} · ${inlineSafe(o.friend.baoboo_id, 20)} asked for changes in a separate copy of ${inlineSafe(o.folder, 80)}.`,
    `Changed ${o.files.length} ${o.files.length === 1 ? "file" : "files"} (+${o.added} −${o.deleted}):`,
    ...(flaggedCount > 0
      ? [`${flaggedCount} of these can run code or change tools once applied — read them first.`]
      : []),
    ...shown.map(
      (f) =>
        `- ${inlineSafe(f.path)} (${STATUS_WORD[f.status]})${f.flag ? " · can run code or change tools: read it first" : ""}`,
    ),
    ...(o.files.length > shown.length
      ? [`- and ${o.files.length - shown.length} more (see the patch)`]
      : []),
    `Made against commit ${o.baseCommit.slice(0, 12)}${o.dirty ? ", including your uncommitted changes" : ""}.`,
    CHECK_LINE[o.check],
    `Nothing was changed in your project. To use these changes, save the attached changes-${o.taskId}.patch in your project folder, read it, and run:`,
    `git apply --check changes-${o.taskId}.patch`,
    `git apply changes-${o.taskId}.patch`,
    "Then mark it as merged or discard it in the app.",
  ];
  return lines.join("\n");
}

export interface PendingChanges {
  task_id: string;
  conversation_id: string;
  grantee_id: string;
  files_changed: number;
  created_at: string;
}

export const OPEN_COPIES_MAX = 5;

export function supersededInChat<
  C extends Pick<CopyRow, "conversation_id" | "fork_key" | "copy_key" | "state">,
>(
  kept: readonly C[],
  o: {
    conversationId: string;
    key: string;
    busyForkKeys: ReadonlySet<string>;
    pendingCopyKeys: ReadonlySet<string>;
  },
): C[] {
  const conv = o.conversationId.toLowerCase();
  return kept.filter(
    (c) =>
      c.conversation_id.toLowerCase() === conv &&
      c.fork_key !== o.key &&
      (c.state === "open" || c.state === "stale") &&
      !o.busyForkKeys.has(c.fork_key) &&
      !o.pendingCopyKeys.has(c.copy_key),
  );
}

export const sandboxForkKey = (source: string, conv: string, who: string): string =>
  crypto
    .createHash("sha256")
    .update(`${source}\n${conv}\nsandbox\n${who}`)
    .digest("hex")
    .slice(0, 32);

export const PLAIN_ERROR: Record<string, string> = {
  disk_floor: "There is not enough free disk space on the owner's computer for a separate copy.",
  disk: "The request used more disk space than allowed.",
  timeout: "The request ran out of time.",
  not_git: "The project is not a git repository, so a separate copy cannot be made.",
  not_git_root:
    "The shared folder is not the top of its git repository, so a separate copy cannot be made.",
  hard_link: "The changes could not be collected safely.",
  task_space: "The owner's computer has no room for another separate copy.",
  project_gone:
    "The project folder of this request was moved or replaced after it was checked, so no copy was made.",
  protected_folder:
    "The copy's folder is, or holds, a folder Baoboo keeps closed to other people's questions, so the separate copy was not started. The owner can share a narrower project folder.",
  closed_place_unchecked:
    "Baoboo couldn't open a folder it has to check first on the owner's computer, so the separate copy was not started. The owner can make sure their account can open Baoboo's folders and app folders there, then the request can be sent again.",
  sweep_cannot_list:
    "The owner's computer couldn't check that the AI's work had fully stopped, so this answer wasn't sent, to be safe. Try again in a minute; if it keeps happening, the owner can restart their computer.",
  sweep_survivors:
    "Something the AI started on the owner's computer wouldn't stop, so this answer wasn't sent, to be safe. Try again in a minute; if it keeps happening, the owner can restart their computer.",
  settings_too_large:
    "The list of places kept private on the owner's computer is over Baoboo's 1 MiB limit for the AI's app settings, so the separate copy was not started.",
};

export class SandboxLane {
  readonly records: SandboxRecords;
  private cache: string | undefined;

  constructor(private readonly h: SandboxHost) {
    this.records = new SandboxRecords(h.rt.store);
  }

  private cacheDir(): string {
    if (this.h.cacheDir) return this.h.cacheDir;
    this.cache ??= execFileSync("getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).trim();
    return this.cache;
  }

  private patchDir(): string {
    return path.join(this.h.agentDir, "changes");
  }

  async run(w: TaskWake, io: TaskIo, b: BindingRecord, taskId: string): Promise<void> {
    const h = this.h;
    const task = h.tasks.get(taskId)!;
    const life = new RunLifecycle({
      wakeId: w.wakeId,
      conversationId: w.conversationId,
      wire: io.wire,
      now: h.now,
    });
    life.started();
    h.tasks.update(taskId, { state: "preparing" });
    h.bs.insertDelivery({
      wake_id: w.wakeId,
      conversation_id: w.conversationId,
      session_id: b.nativeSessionId,
      nonce: "",
      state: "active",
      role: w.role,
      chat_id: w.conversationId,
      deny_paths: [],
      workdir: b.workdir,
      offset: 0,
      created_at: new Date(h.now()).toISOString(),
      message_id: w.messageId,
      kind: "fork",
    });
    const projectPin = h.bs.deliveryPins(w.wakeId)?.project;
    const project = pinnedProject(projectPin);
    const slot: Slot = {};
    h.track(w.wakeId, slot);
    const calls: string[] = [];
    let reg: { unregister(): void; token: string } | undefined;
    let watch: NodeJS.Timeout | undefined;
    const fail = async (
      state: "failed" | "cancelled" | "unknown",
      reason: string,
    ): Promise<void> => {
      h.tasks.update(taskId, { state, ended_at: h.now(), error: reason });
      if (reason === "permission_changed")
        io.wire.set({ phase: "unreachable", reason: "permission_changed" });
      life.finish(failed(state === "cancelled" ? "cancelled" : "crashed"));
      const quit = reason === "shutting_down" && !io.aborted();
      await io.finish(
        quit
          ? { outcome: "no_reply", delivery: "no_reply", deliveryReason: "interrupted" }
          : state === "cancelled"
            ? { outcome: "no_reply", delivery: "dropped" }
            : {
                outcome: "error",
                delivery: "fork",
                error: PLAIN_ERROR[reason] ?? "The request failed.",
              },
      );
    };
    try {
      const codex = b.host === "codex";
      if (codex && !h.codex) return await fail("failed", "host_config");
      const facts = codex ? h.codex!.facts : h.facts;
      const key = sandboxForkKey(b.nativeSessionId, w.conversationId, await h.askerMark(w));
      const prev = this.records.copy(key);
      let base: string;
      try {
        base = ensureBase(this.cacheDir());
      } catch {
        return await fail("failed", "task_folder");
      }
      const reuse =
        !!prev &&
        prev.state === "open" &&
        prev.grants_json === task.grants_json &&
        provenOurs(base, prev.copy_key, prev.owner_token) &&
        (!codex ||
          codexForkUsable(dirNow(h.codex!.home), {
            sourceThreadId: b.nativeSessionId,
            forkThreadId: prev.native_child_id,
          }) === "usable");
      if (
        prev &&
        (prev.state === "open" || prev.state === "stale") &&
        !reuse &&
        !this.records.pending().some((x) => x.copy_key === prev.copy_key)
      )
        this.closeCopy(prev, "superseded");
      for (const c of supersededInChat(this.records.kept(), {
        conversationId: w.conversationId,
        key,
        busyForkKeys: new Set(
          h.tasks
            .unfinished()
            .filter((t) => t.task_id !== taskId)
            .flatMap((t) => (t.fork_key ? [t.fork_key] : [])),
        ),
        pendingCopyKeys: new Set(this.records.pending().map((x) => x.copy_key)),
      }))
        this.closeCopy(c, "superseded");
      if (!reuse && this.openCopies() >= OPEN_COPIES_MAX) return await fail("failed", "task_space");
      const copyKey = reuse ? prev!.copy_key : crypto.randomBytes(16).toString("hex");
      const token = reuse ? prev!.owner_token : newOwnerToken();
      let forkId = reuse ? prev!.native_child_id : crypto.randomUUID();
      h.tasks.update(taskId, {
        fork_key: key,
        native_child_id: codex && !reuse ? null : forkId,
        fork_reused: reuse ? 1 : 0,
      });
      if (!reuse)
        this.records.beginCopy({
          fork_key: key,
          copy_key: copyKey,
          owner_token: token,
          native_child_id: forkId,
          conversation_id: w.conversationId,
          grants_json: task.grants_json,
          created_at: h.now(),
          last_used_at: h.now(),
        });
      await h.ensureReplyHost();
      reg = h.replyHost.register({
        post: async (text) => {
          if (slot.cancelled)
            return {
              ok: false,
              why: "this request was stopped, so nothing more can be posted for it. Finish now.",
            };
          if (scanSecrets(text).hit) {
            slot.cancelled = "secret";
            h.bs.addHeld({
              id: newId(),
              wake_id: w.wakeId,
              chat_id: w.conversationId,
              conversation_id: w.conversationId,
              kind: "secret",
              text,
              file_path: null,
              content_sha: heldContentSha(text, null),
              reply_to: null,
              detail: "an answer from a friend's request that may contain a password or key",
            });
            slot.handle?.cancel();
            return {
              ok: false,
              why: "Baoboo held the answer for possible credentials and stopped this request. Leave it unsent. If you can report the outcome, say it was held for owner review and omit its contents.",
            };
          }
          calls.push(text);
          return { ok: true, messageId: null, note: REPLY_KEPT_NOTE };
        },
      });
      watch = setInterval(
        () => {
          if (slot.cancelled) return;
          if (io.aborted() || !h.stillHolds(task.grants_json)) {
            slot.cancelled = io.aborted() ? "cancelled" : "permission_changed";
            slot.post?.abort();
            slot.handle?.cancel();
          }
        },
        Math.max(50, h.pollMs),
      );
      watch.unref?.();
      const real = (p: string) => {
        try {
          return fs.realpathSync(p);
        } catch {
          return p;
        }
      };
      const marker = `BBO-${crypto.randomBytes(16).toString("hex")}`;
      const handOff = await reportHandOff(h.rt, w.wakeId, "headless");
      if (!mayHandOff(handOff)) {
        if (!reuse) this.records.markStale(key);
        h.tasks.update(taskId, { state: "cancelled", ended_at: h.now(), error: "canceled" });
        life.finish(failed("cancelled"));
        if (handOff === "failed") await reportRelease(h.rt, w.wakeId, "report_failed");
        io.silence?.();
        await io.finish({ outcome: "no_reply", delivery: "dropped" });
        return;
      }
      if (!w.fromPinnedOwner)
        h.rt.store.startFriendRun({
          wakeId: w.wakeId,
          conversationId: w.conversationId,
          cli: "claude",
          sender: { actorId: w.senderId, baobooId: w.senderHandle, name: w.senderName },
          execPolicy: "copy",
          couldWrite: false,
        });
      if (project === undefined || pinnedProject(projectPin) !== project) {
        if (!reuse) this.records.markStale(key);
        return await fail("failed", "project_gone");
      }
      const res: SandboxRunResult = await runSandbox({
        claudeBin: h.claudeBin,
        cacheDir: this.cacheDir(),
        home: real(h.home),
        project,
        stillThere: () => pinnedProject(projectPin) === project,
        dataDir: real(h.dataDir),
        agentDir: real(h.agentDir),
        sourceSessionId: b.nativeSessionId,
        forkId,
        forkKey: copyKey,
        ownerToken: token,
        continueFork: reuse,
        baseTree: reuse ? prev!.base_tree : undefined,
        mcpConfig: h.replyHost.configFor(reg.token),
        toolNames: [TASK_REPLY_TOOL_FULL],
        ...(codex
          ? {
              codex: {
                bin: h.codex!.bin,
                home: dirNow(h.codex!.home),
                mcpUrl: `${h.replyHost.url}`,
                bearer: { name: CODEX_TASK_BEARER, value: reg.token },
                devRoots: codexDevRootsNow(real(h.home), "sandbox"),
                taskTools: CODEX_TASK_TOOLS,
                ...(h.codex!.featureCheck ? { featureCheck: h.codex!.featureCheck } : {}),
              },
            }
          : {}),
        aiHandle: h.rt.handle,
        otherAiHandles: otherAiAreas(
          path.dirname(path.dirname(h.agentDir)),
          h.rt.workspacesDir,
          h.rt.handle,
        ).map((a) => path.basename(a)),
        prompt: (p) =>
          sandboxPrompt({
            marker,
            taskId,
            chatId: w.conversationId,
            fromName: w.senderName,
            fromBaobooId: w.senderHandle,
            role: w.role,
            label: w.roleLabel,
            flagged: w.flagged,
            text: w.text,
            parts: w.parts,
            context: w.context,
            depsNote: p.depsNote,
            tempDir: p.tempDir,
          }),
        model: h.model,
        timeoutMs: sandboxTimeoutMs(task.budget as BudgetPreset, w.limits),
        envBase: b.host === "codex" ? h.env : sessionClaudeEnv(h.env, b.hostDir, h.home),
        rules: h.facts.rules(),
        exportDir: path.join(h.agentDir, "exports", taskId),
        taskId,
        mayStart: (lw) => !slot.cancelled && !io.aborted() && h.allowedNow(w, b, task, lw),
        onStage: (s) => {
          if (s === "preparing_copy") io.wire.set({ phase: "working", reason: "preparing_copy" });
          if (s === "running") h.tasks.update(taskId, { state: "running", started_at: h.now() });
          if (s === "collecting") h.tasks.update(taskId, { state: "collecting" });
        },
        onStart: (hd) => {
          slot.handle = hd;
          if (hd.pid) facts.addOwnPid(hd.pid);
          if (codex) life.update({ kind: "working", reason: "accepted" });
        },
        onEvent: (ev) => {
          if (ev.type === "system" && ev.subtype === "init")
            life.update({ kind: "working", reason: "accepted" });
        },
        ...(h.seams ?? {}),
      });
      if (slot.handle?.pid) facts.removeOwnPid(slot.handle.pid);
      h.tasks.recordUsage(taskId, res.freshTokens, res.usageJson);
      if (codex && !reuse && res.initSessionId) {
        forkId = res.initSessionId;
        h.tasks.update(taskId, { native_child_id: forkId });
        this.records.setChild(copyKey, forkId);
      }
      if (res.started && res.baseTree) {
        if (reuse) this.records.touchCopy(copyKey, h.now());
        else
          this.records.openCopy(copyKey, {
            baseTree: res.baseTree,
            baseCommit: res.prepared?.baseCommit ?? "",
            dirty: !!res.prepared?.dirty,
            state: res.initSessionId === forkId ? "open" : "broken",
            at: h.now(),
          });
      } else if (!reuse) {
        this.records.markStale(key);
      }
      if (slot.cancelled === "secret") {
        h.tasks.update(taskId, { state: "failed", ended_at: h.now(), error: "secret" });
        io.wire.set({ phase: "waiting_approval", reason: "reply_review" });
        life.finish(failed("needs_owner_permission"));
        await io.finish({ outcome: "no_reply", delivery: "owner_review" });
        return;
      }
      if (slot.cancelled) return await fail("cancelled", slot.cancelled);
      if (res.outcome === "unknown") return await fail("unknown", res.reason ?? "unknown");
      if (res.outcome !== "done" || !res.set) {
        if (res.reason === "permission_changed")
          return await fail("cancelled", "permission_changed");
        return await fail(
          res.outcome === "cancelled" ? "cancelled" : "failed",
          res.reason ?? "failed",
        );
      }
      if (!(await untilChecked((lw) => h.allowedNow(w, b, task, lw))))
        return await fail("cancelled", "permission_changed");
      const set = res.set;
      const changed = set.files.length > 0;
      const pick = pickAnswer(calls, parseStream(res.run?.stdout ?? ""));
      const reply =
        pick.kind === "answer"
          ? pick.text
          : pick.kind === "cut"
            ? NO_ANSWER_LINE.cut
            : !changed && !res.exports.some((x) => x.state === "sent" || x.state === "held")
              ? NO_ANSWER_LINE.none
              : undefined;
      const text = [
        reply ?? "",
        changed ? changedLine(set.files.length, set.added, set.deleted) : "",
      ]
        .filter((x) => x !== "")
        .join("\n\n");
      const sent: string[] = [];
      try {
        if (text !== "")
          sent.push(
            (await h.post(w, b, task, slot, {
              type: "text",
              content: w.conversationType === "group" ? withoutMentions(text) : text,
              mentions: [],
              mention_all: false,
            })) ?? "sent",
          );
        const up = new ToolHandlers(h.rt);
        const failedNames: string[] = [];
        const uploaded: { name: string; fileId: string; type: string }[] = [];
        for (const e of res.exports) {
          if (e.state === "held" && e.file) {
            h.bs.addHeld({
              id: newId(),
              wake_id: w.wakeId,
              chat_id: w.conversationId,
              conversation_id: w.conversationId,
              kind: "file",
              text: null,
              file_path: e.file,
              content_sha: heldContentSha(null, e.file),
              reply_to: null,
              detail:
                e.reason === "unscannable"
                  ? "a file from a friend's request that Baoboo can't check for a password or key"
                  : "a file from a friend's request that may contain a password or key",
            });
            continue;
          }
          if (e.state !== "sent" || !e.file) continue;
          const mime = mimeFor(e.file);
          let fileId: string | undefined;
          for (let attempt = 0; attempt < 2 && fileId === undefined; attempt++) {
            if (slot.cancelled === "permission_changed") break;
            const exported = openDaemonFile(e.file);
            try {
              fileId = await up.uploadFile(w.conversationId, {
                file: exported,
                filename: e.name!,
                mime,
              });
            } catch (err) {
              h.log.warn("sandbox file not uploaded", {
                wake_id: w.wakeId,
                attempt,
                error: errorMessage(err),
              });
              if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
            } finally {
              exported.close();
            }
          }
          if (slot.cancelled === "permission_changed") throw new Error("permission_changed");
          if (fileId === undefined) failedNames.push(e.name!);
          else uploaded.push({ name: e.name!, fileId, type: messageTypeFor(e.file, mime) });
        }
        const groups = [
          uploaded.filter((u) => u.type === "image"),
          uploaded.filter((u) => u.type !== "image"),
        ];
        for (const g of groups) {
          for (let at = 0; at < g.length; at += LIMITS.attachments_max) {
            const part = g.slice(at, at + LIMITS.attachments_max);
            const post = async (items: typeof part, key: string) =>
              (await h.post(
                w,
                b,
                task,
                slot,
                {
                  type: items[0]!.type === "image" ? "image" : "file",
                  file_ids: items.map((u) => u.fileId),
                  mentions: [],
                  mention_all: false,
                },
                key,
              )) ?? "sent";
            const key = newId();
            let refused = false;
            let done = false;
            for (let attempt = 0; attempt < 2 && !done && !refused; attempt++) {
              try {
                sent.push(await post(part, key));
                done = true;
              } catch (err) {
                h.log.warn("sandbox file message not sent", {
                  wake_id: w.wakeId,
                  attempt,
                  error: errorMessage(err),
                });
                if (slot.cancelled === "permission_changed") throw err;
                refused =
                  err instanceof ApiError &&
                  err.fromServer &&
                  err.status >= 400 &&
                  err.status < 500 &&
                  err.status !== 429 &&
                  err.status !== 408;
              }
            }
            if (done) continue;
            if (!refused || part.length === 1) {
              for (const u of part) failedNames.push(u.name);
              continue;
            }
            for (const u of part) {
              try {
                sent.push(await post([u], newId()));
              } catch (err) {
                if (slot.cancelled === "permission_changed") throw err;
                failedNames.push(u.name);
              }
            }
          }
        }
        const note = skippedLine(fileTroubles(res.exports, failedNames), (n) => scanSecrets(n).hit);
        if (note !== "")
          sent.push(
            (await h.post(w, b, task, slot, {
              type: "text",
              content: w.conversationType === "group" ? withoutMentions(note) : note,
              mentions: [],
              mention_all: false,
            })) ?? "sent",
          );
      } catch (err) {
        h.log.warn("sandbox answer not sent", { wake_id: w.wakeId, error: errorMessage(err) });
        if (slot.cancelled === "permission_changed")
          return await fail("cancelled", "permission_changed");
        h.tasks.update(taskId, {
          state: "failed",
          ended_at: h.now(),
          error: "post_failed",
          reply_message_ids: JSON.stringify(sent),
        });
        life.finish(failed("crashed"));
        await io.finish({
          outcome: sent.length ? "replied" : "error",
          delivery: "fork",
          ...(sent.length ? {} : { error: "The answer could not be sent." }),
        });
        return;
      }
      h.tasks.update(taskId, { state: "replied", reply_message_ids: JSON.stringify(sent) });
      if (changed) {
        const patchFile = path.join(this.patchDir(), `changes-${taskId}.patch`);
        fs.mkdirSync(this.patchDir(), { recursive: true, mode: 0o700 });
        fs.writeFileSync(patchFile, set.patch, { mode: 0o600 });
        const copy = this.records.copyByKey(copyKey)!;
        const friend = { name: w.senderName, baoboo_id: w.senderHandle ?? "unknown" };
        this.records.putChanges({
          task_id: taskId,
          conversation_id: w.conversationId,
          grantee: w.senderId,
          fork_key: key,
          copy_key: copyKey,
          patch_file: patchFile,
          patch_sha256: set.sha256,
          files_json: JSON.stringify(set.files),
          doc: reviewDoc({
            aiId: h.rt.actorId,
            taskId,
            project: b.workdir,
            baseCommit: copy.base_commit,
            baseTree: copy.base_tree,
            postTree: res.postTree!,
            dirty: copy.dirty === 1,
            friend,
            set,
          }),
          state: "pending",
          created_at: h.now(),
          resolved_at: null,
          card_message_id: null,
        });
        h.tasks.update(taskId, { state: "changes_ready", ended_at: h.now() });
        await this.announce(taskId, b, friend).catch((err) =>
          h.log.warn("the owner's card for the changes was not sent", { error: errorMessage(err) }),
        );
        h.reportIndex();
      } else h.tasks.update(taskId, { state: "closed", ended_at: h.now() });
      life.finish(res.status!, { fromHost: true, treeAlive: false });
      await io.finish({ outcome: sent.length ? "replied" : "no_reply", delivery: "fork" });
    } catch (err) {
      h.log.error("sandbox task failed", { wake_id: w.wakeId, error: errorMessage(err) });
      h.tasks.update(taskId, { state: "failed", ended_at: h.now(), error: "internal" });
      life.finish(failed("crashed"));
      await io
        .finish({ outcome: "error", delivery: "no_reply", error: "internal error" })
        .catch(() => undefined);
    } finally {
      if (watch) clearInterval(watch);
      reg?.unregister();
      h.untrack(w.wakeId);
      life.close();
    }
  }

  private openCopies(): number {
    return this.records.kept().length;
  }

  async announce(
    taskId: string,
    b: BindingRecord,
    friend: { name: string; baoboo_id: string },
  ): Promise<void> {
    const c = this.records.changes(taskId);
    const owner = this.h.ownerId();
    if (!c || !owner) return;
    const files = JSON.parse(c.files_json) as ChangedFile[];
    const doc = JSON.parse(c.doc) as { base_commit: string; dirty_base: boolean };
    const check = await checkPatchFile(b.workdir, c.patch_file, c.patch_sha256);
    const dm = await this.h.rt.api.request("POST", "/v1/conversations/dm", {
      body: { v: 1, peer_actor_id: owner },
    });
    const conv = (dm.data as { conversation?: { id?: string } }).conversation?.id;
    if (!conv) return;
    const patch = openDaemonFile(c.patch_file);
    let fileId: string;
    try {
      fileId = await new ToolHandlers(this.h.rt).uploadFile(
        conv,
        {
          file: patch,
          filename: `changes-${taskId}.patch`,
          mime: "text/x-diff",
        },
        { content: "owner" },
      );
    } finally {
      patch.close();
    }
    const res = await this.h.rt.api.request("POST", `/v1/conversations/${conv}/messages`, {
      body: {
        v: 1,
        client_msg_id: newId(),
        type: "file",
        content: ownerCard({
          taskId,
          friend,
          folder: path.basename(b.workdir),
          files,
          added: files.reduce((s, f) => s + f.added, 0),
          deleted: files.reduce((s, f) => s + f.deleted, 0),
          baseCommit: doc.base_commit,
          dirty: doc.dirty_base,
          check,
        }),
        file_ids: [fileId],
        mentions: [],
        mention_all: false,
      },
      maxRetries: 1,
    });
    this.records.setCard(taskId, (res.data as { message?: { id?: string } })?.message?.id ?? null);
  }

  pendingForIndex(): PendingChanges[] {
    return this.records.pending().map((c) => ({
      task_id: c.task_id,
      conversation_id: c.conversation_id,
      grantee_id: c.grantee,
      files_changed: (JSON.parse(c.files_json) as unknown[]).length,
      created_at: new Date(c.created_at).toISOString(),
    }));
  }

  onResolve(payload: unknown): boolean {
    const p = ChangesResolveEventPayloadSchema.safeParse(payload);
    if (!p.success) return false;
    const c = this.records.changes(p.data.task_id);
    if (!c) return false;
    const ok = this.records.resolve(
      c.task_id,
      p.data.action === "merged" ? "merged" : "discarded",
      this.h.now(),
    );
    if (!ok) return false;
    this.h.tasks.update(c.task_id, { state: "closed" });
    if (p.data.action === "discard") this.dropChanges(c);
    const copy = this.records.copyByKey(c.copy_key);
    if (copy && (copy.state === "open" || copy.state === "stale"))
      this.closeCopy(copy, p.data.action);
    this.h.reportIndex();
    return true;
  }

  private dropChanges(c: ChangesRow): void {
    try {
      fs.rmSync(c.patch_file, { force: true });
    } catch {
    }
  }

  closeCopy(c: CopyRow, why: string): void {
    let base: string;
    try {
      base = ensureBase(this.cacheDir());
    } catch {
      return;
    }
    const r = removePlace(base, c.copy_key, c.owner_token);
    if (r === "not_proven")
      this.h.log.warn("a task copy was left in place: it could not be proven ours", { why });
    this.h.facts.purgeFork(c.native_child_id, undefined);
    this.records.setCopyState(c.copy_key, r === "not_proven" || r === "error" ? "kept" : "closed");
  }

  sweep(busyForkKeys: ReadonlySet<string>): void {
    const now = this.h.now();
    for (const c of this.records.pending()) {
      const t = this.h.tasks.get(c.task_id);
      const holds = !!t && this.h.stillHolds(t.grants_json);
      const old = now - c.created_at >= TASK_LIMITS.sandbox_retention_ms;
      if (holds && !old) continue;
      if (this.records.resolve(c.task_id, holds ? "expired" : "discarded", now)) {
        this.h.tasks.update(c.task_id, { state: "closed" });
        this.dropChanges(c);
        this.h.reportIndex();
      }
    }
    for (const c of this.records.kept()) {
      if (busyForkKeys.has(c.fork_key)) continue;
      const pending = this.records.pending().some((x) => x.copy_key === c.copy_key);
      const holds = this.h.stillHolds(c.grants_json);
      const old = now - c.last_used_at >= TASK_LIMITS.sandbox_retention_ms;
      if (pending || (holds && !old && c.state === "open")) continue;
      this.closeCopy(c, holds ? "expired" : "permission_changed");
    }
  }
}

function openDaemonFile(p: string): VerifiedFile {
  const fd = openNoLinks(p, fs.constants.O_RDONLY);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1)
      throw new PathRefused(`it is not a plain file with one link: ${p}`);
    return { fd, path: p, size: st.size, close: () => fs.closeSync(fd) };
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

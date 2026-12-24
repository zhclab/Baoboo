// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  OnecmdHostContextSchema,
  OnecmdProposalSchema,
  OnecmdTargetSchema,
  OnecmdTicketSchema,
} from "@baoboo/protocol";
import { generateDeviceKey, saveDeviceKey } from "../core/keys.js";
import type { BindingRecord } from "../session-bind/bind-store.js";

const FOLDER = "pending-onecmd";
const UNANSWERED_MS = 20 * 60_000;

const RecordSchema = z
  .looseObject({
    host: z.enum(["claude-code", "claude-desktop"]),
    nativeSessionId: z.string().min(1),
    workdir: z.string().min(1),
    label: z.string().min(1),
    confirmed: z.literal(false),
  })
  .transform((r) => r as unknown as BindingRecord);

const StateSchema = z.strictObject({
  v: z.literal(1),
  ticket: OnecmdTicketSchema,
  server: z.string().min(1),
  noService: z.boolean(),
  conversation: z.string().min(1).optional(),
  startedAt: z.number().optional(),
  context: OnecmdHostContextSchema.optional(),
  stage: z
    .strictObject({
      proposal: OnecmdProposalSchema,
      target: OnecmdTargetSchema,
      checkCode: z.string().min(1).optional(),
      record: RecordSchema,
    })
    .optional(),
  adopted: z.literal(true).optional(),
  acknowledged: z.literal(true).optional(),
});
export type OnecmdState = z.output<typeof StateSchema>;
export type OnecmdAsked = OnecmdState & { context: NonNullable<OnecmdState["context"]> };
export const isAsked = (s: OnecmdState): s is OnecmdAsked => s.context !== undefined;

export const onecmdFolder = (home: string): string => path.join(home, FOLDER);
const lineFolder = (home: string, ticket: string): string =>
  path.join(
    onecmdFolder(home),
    crypto.createHash("sha256").update(ticket).digest("hex").slice(0, 24),
  );
export const onecmdKeyFile = (home: string, ticket: string): string =>
  path.join(lineFolder(home, ticket), "device.key");
const stateFile = (dir: string): string => path.join(dir, "state.json");

const privateDir = (dir: string): void => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
};

export function saveOnecmdState(home: string, state: OnecmdState): void {
  privateDir(onecmdFolder(home));
  const dir = lineFolder(home, state.ticket);
  privateDir(dir);
  writeState(dir, state);
}

function writeState(dir: string, state: OnecmdState): void {
  const tmp = `${stateFile(dir)}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, stateFile(dir));
}

export function startOnecmdState(home: string, state: OnecmdState): boolean {
  privateDir(onecmdFolder(home));
  const dir = lineFolder(home, state.ticket);
  const aside = `${dir}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.new`;
  try {
    privateDir(aside);
    saveDeviceKey(path.join(aside, "device.key"), generateDeviceKey().privateKey);
    writeState(aside, state);
    for (let tries = 0; ; tries++) {
      try {
        fs.renameSync(aside, dir);
        return true;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "ENOTEMPTY" && code !== "EEXIST") throw e;
        if (tries > 0 || readLine(home, dir, Date.now())) return false;
      }
    }
  } finally {
    fs.rmSync(aside, { recursive: true, force: true });
  }
}

export function clearOnecmdState(home: string, ticket: string): void {
  fs.rmSync(lineFolder(home, ticket), { recursive: true, force: true });
  try {
    fs.rmdirSync(onecmdFolder(home));
  } catch {
  }
}

function readLine(home: string, dir: string, now: number): OnecmdState | undefined {
  try {
    const root = fs.lstatSync(onecmdFolder(home));
    const d = fs.lstatSync(dir);
    const st = fs.lstatSync(stateFile(dir));
    if (root.isDirectory() && d.isDirectory() && st.isFile() && (st.mode & 0o077) === 0) {
      const r = StateSchema.safeParse(JSON.parse(fs.readFileSync(stateFile(dir), "utf8")));
      if (r.success && lineFolder(home, r.data.ticket) === dir) {
        const { context, stage } = r.data;
        const until = context
          ? Date.parse(context.reservation.expiresAt)
          : st.mtimeMs + UNANSWERED_MS;
        if (now < until || (context && stage)) return r.data;
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" && !fs.existsSync(dir)) return undefined;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return undefined;
}

export function readOnecmdState(
  home: string,
  ticket: string,
  now: number = Date.now(),
): OnecmdState | undefined {
  return readLine(home, lineFolder(home, ticket), now);
}

export function readOnecmdStates(home: string, now: number = Date.now()): OnecmdState[] {
  let names: string[];
  try {
    names = fs.readdirSync(onecmdFolder(home));
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.includes("."))
    .flatMap((n) => readLine(home, path.join(onecmdFolder(home), n), now) ?? [])
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
}

export function keptOnecmdState(
  home: string,
  conversation: string | undefined,
  now: number = Date.now(),
): OnecmdState | undefined {
  const all = readOnecmdStates(home, now);
  const here = all.find((s) => conversation !== undefined && s.conversation === conversation);
  return here ?? (all.length === 1 ? all[0] : undefined);
}
